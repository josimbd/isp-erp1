"""Exercise release orchestration and the reviewed SQL gates without live services."""
import hashlib
import importlib.util
import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import sqlite3
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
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
            "npx": 'printf "%s\\n" "$@" > "$FIXTURE/publish-args"; echo publish >> "$FIXTURE/calls"; test -z "$AMBIGUOUS" || exit 1; echo "$REV" > "$FIXTURE/live"',
            "curl": 'echo "HTTP/2 200"; old=0000000000000000000000000000000000000000; if test -f "$FIXTURE/live"; then old=$(cat "$FIXTURE/live"); fi; echo "X-Jupiter-Release-SHA: $old"',
            "python3": '''echo "$*" >> "$FIXTURE/events"
                if [[ "$2" == *preflight.py ]]; then
                    [[ -z "$NO_SCHEMA" ]] && bash "$FIXTURE/lib/design-gate.sh" publish "$5"
                elif [[ "$2" == *storage-vault.py && "$3" == check ]]; then
                    [[ -z "$BAD_VAULT" ]] || exit 1
                    if [[ -n "$REMOTE_VAULT" || -f "$FIXTURE/vault-appeared" ]]; then echo preserve; else echo upload; fi
                    [[ -z "$VAULT_APPEARS_AFTER_CHECK" ]] || touch "$FIXTURE/vault-appeared"
                elif [[ "$2" == *storage-vault.py && "$3" == verify ]]; then
                    [[ -z "$MISSING_PUBLISHED_VAULT" ]]
                elif [[ "$2" == *bkash-v2-release-secrets.py && "$3" == check ]]; then
                    [[ -z "$BAD_V2" ]]
                elif [[ "$2" == *bkash-v2-release-secrets.py && "$3" == prepare ]]; then
                    if [[ -n "$ENROLL_V2" ]]; then touch "$5"; echo upload
                    elif [[ "$6" == upload ]]; then echo storage
                    else echo preserve; fi
                elif [[ "$2" == *bkash-v2-release-secrets.py && "$3" == verify ]]; then
                    [[ -z "$MISSING_PUBLISHED_V2" ]]
                fi''',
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
    def test_storage_key_is_part_of_one_publish_and_existing_remote_is_preserved(self):
        result=self.invoke()
        self.assertEqual(result.returncode,0,result.stderr)
        args=(self.root/"publish-args").read_text().splitlines()
        self.assertEqual(args.count("--secrets-file"),1)
        self.assertEqual(args[args.index("--secrets-file")+1],str(self.root/"credentials/storage-vault-secrets"))
        self.assertIn("--keep-vars",args)
        self.assertFalse(list((self.root/"pub").glob("artifact.*")))
        self.assertEqual(self.calls().count("publish"),1)
    def test_v2_secret_enrollment_uses_the_single_canonical_upload(self):
        result=self.invoke(ENROLL_V2="1",REMOTE_VAULT="1")
        self.assertEqual(result.returncode,0,result.stderr)
        args=(self.root/"publish-args").read_text().splitlines()
        self.assertEqual(args.count("--secrets-file"),1)
        self.assertTrue(args[args.index("--secrets-file")+1].endswith("/first-enrollment-secrets.json"))
        self.assertEqual(self.calls().count("publish"),1)
        self.assertFalse(list((self.root/"pub").glob("artifact.*")))

    def test_invalid_v2_secrets_abort_before_schema(self):
        self.assertNotEqual(self.invoke(BAD_V2="1").returncode,0)
        self.assertEqual(self.calls(),["qa"])
        self.assertFalse((self.root/"pub/submitting").exists())

    def test_storage_remote_appearance_is_rechecked_before_submission(self):
        for env in ({"REMOTE_VAULT":"1"},{"VAULT_APPEARS_AFTER_CHECK":"1"}):
            with self.subTest(env=env):
                for file in ("pub/deployed","pub/attempt","live","vault-appeared"):
                    (self.root/file).unlink(missing_ok=True)
                result=self.invoke(**env)
                self.assertEqual(result.returncode,0,result.stderr)
                self.assertNotIn("--secrets-file",(self.root/"publish-args").read_text())
    def test_invalid_storage_input_stops_before_migration_and_intent(self):
        self.assertNotEqual(self.invoke(BAD_VAULT="1").returncode,0)
        self.assertEqual(self.calls(),["qa"])
        self.assertFalse((self.root/"pub/submitting").exists())
    def test_storage_secret_readback_is_required_to_finish_or_reconcile(self):
        self.assertNotEqual(self.invoke(MISSING_PUBLISHED_VAULT="1").returncode,0)
        self.assertFalse((self.root/"pub/deployed").exists())
        self.assertTrue((self.root/"pub/submitting").exists())
        self.assertNotEqual(self.invoke("manual",MISSING_PUBLISHED_VAULT="1").returncode,0)
        self.assertEqual(self.calls().count("publish"),1)
        self.assertEqual(self.invoke().returncode,0)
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

@unittest.skipIf(os.name=="nt","POSIX installer owner-context fixture")
class InstallerMainTests(unittest.TestCase):
    """Run the installer ancestry/QA block against real, isolated Git repositories."""
    MAIN_REF="refs/jupiter-oracle-installer/main"

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.repo=self.root/"repo"
        self.remote=self.root/"remote.git"
        self.repo.mkdir(); self.remote.mkdir(); (self.root/"bin").mkdir()
        self.bash=shutil.which("bash")
        self.env={key:value for key,value in os.environ.items() if not key.startswith("GIT_")}
        self.env.update(GIT_CONFIG_NOSYSTEM="1",GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_CONFIG_SYSTEM=os.devnull,GIT_TERMINAL_PROMPT="0",GIT_ALLOW_PROTOCOL="file")
        self.git_at(self.remote,"init","--quiet","--bare","--initial-branch=main")
        self.git("init","--quiet","--initial-branch=main")
        self.git("config","core.hooksPath",os.devnull)
        self.revision=0
        self.base=self.commit()
        self.main=self.commit()
        self.git("remote","add","origin",str(self.remote))
        self.git("push","--quiet","origin","HEAD:refs/heads/main")
        self.fetch_head=self.repo/".git/FETCH_HEAD"
        self.unrelated=self.git("commit-tree","HEAD^{tree}","-m","Unrelated fixture root")

        installer=(SCRIPTS/"oracle-deploy/install.sh").read_text()
        begin=installer.index("owner=${SUDO_USER:")
        block=installer[begin:installer.index("\nflock -u 8",begin)]
        block=block.replace("/var/lib/jupiter-oracle-publish",'"$FIXTURE/pub"').replace(
            "/var/lib/jupiter-oracle-qa/qualified",'"$FIXTURE/qualified"')
        (self.root/"run.sh").write_text('set -Eeuo pipefail\nrepo="$FIXTURE/repo"\nsha=$1\n'+block+"\n")
        boundaries={
            "runuser": r'''
[[ $# -ge 4 && $1 == -u && $3 == -- ]] || exit 91
[[ $2 == fixture-owner || $2 == jupiter-oracle-publish ]] || exit 92
shift 3
if [[ $1 == git ]]; then
  [[ $2 == -C && $3 == "$FIXTURE/repo" ]] || exit 93
  case "$4" in
    fetch)
      printf '%s\n' fetch >> "$FIXTURE/calls"
      "$@" || exit $?
      if [[ -n ${FIXTURE_REPLACE_FETCH_HEAD-} ]]; then
        printf '%s\t\tbranch fixture of local-fixture\n' "$FIXTURE_REPLACE_FETCH_HEAD" > "$FIXTURE/repo/.git/FETCH_HEAD"
      fi
      exit 0 ;;
    push) printf '%s\n' push >> "$FIXTURE/calls" ;;
  esac
fi
exec "$@"
''',
            "install": r'''
[[ $# == 8 && $1 == -d && $2 == -m && $3 == 0755 && $4 == -o &&
   $5 == jupiter-oracle-publish && $6 == -g && $7 == jupiter-oracle-publish &&
   $8 == "$FIXTURE/pub" ]] || exit 94
mkdir -p -- "$8"
''',
            "systemctl": r'''
[[ $# == 2 && $1 == start && $2 == jupiter-oracle-qa.service ]] || exit 95
printf '%s\n' qa >> "$FIXTURE/calls"
[[ $(cat "$FIXTURE/pub/request") == "$FIXTURE_CANDIDATE" &&
   $(cat "$FIXTURE/pub/bootstrap") == "$FIXTURE_CANDIDATE" ]] || exit 96
[[ ${FIXTURE_QA_RESULT-} != failed ]] || exit 7
if [[ ${FIXTURE_QA_RESULT-} == wrong ]]; then
  printf '%040d\n' 0 > "$FIXTURE/qualified"
else
  printf '%s\n' "$FIXTURE_CANDIDATE" > "$FIXTURE/qualified"
fi
''',
        }
        for name,body in boundaries.items():
            path=self.root/"bin"/name
            path.write_text("#!/usr/bin/env bash\nset -euo pipefail\n"+body)
            path.chmod(0o755)

    def git_at(self,path,*args):
        return subprocess.check_output(["git","-c","core.hooksPath="+os.devnull,
            "-c","commit.gpgsign=false","-c","user.name=Installer fixture",
            "-c","user.email=fixture@example.invalid","-C",str(path),*args],
            env=self.env,text=True,stderr=subprocess.PIPE,timeout=10).strip()

    def git(self,*args):
        return self.git_at(self.repo,*args)

    def commit(self):
        self.revision+=1
        (self.repo/"payload.txt").write_text("Fixture revision "+str(self.revision)+"\n")
        self.git("add","payload.txt")
        self.git("commit","--quiet","--no-gpg-sign","-m","Fixture revision "+str(self.revision))
        return self.git("rev-parse","HEAD")

    def invoke(self,candidate=None,**extra):
        candidate=candidate or self.main
        (self.root/"calls").unlink(missing_ok=True)
        env={**self.env,"PATH":str(self.root/"bin")+os.pathsep+self.env["PATH"],
             "FIXTURE":str(self.root),"SUDO_USER":"fixture-owner","FIXTURE_CANDIDATE":candidate,**extra}
        return subprocess.run([self.bash,str(self.root/"run.sh"),candidate],env=env,cwd=self.root,
                              capture_output=True,text=True,timeout=30)

    def calls(self):
        path=self.root/"calls"
        return path.read_text().splitlines() if path.exists() else []

    def remote_main(self):
        return self.git_at(self.remote,"rev-parse","refs/heads/main")

    def test_equal_main_works_with_missing_or_unreadable_fetch_head(self):
        result=self.invoke()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertFalse(self.fetch_head.exists(),"Installer must not recreate the shared FETCH_HEAD")
        self.assertEqual(self.calls(),["fetch"])
        original=(self.unrelated+"\t\tbranch fixture of local-fixture\n").encode()
        self.fetch_head.write_bytes(original)
        self.fetch_head.chmod(0o200)
        try:
            if os.geteuid()!=0:
                self.assertFalse(os.access(self.fetch_head,os.R_OK))
            result=self.invoke()
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertEqual(stat.S_IMODE(self.fetch_head.stat().st_mode),0o200)
        finally:
            self.fetch_head.chmod(0o600)
        self.assertEqual(self.fetch_head.read_bytes(),original)
        self.assertEqual(self.calls(),["fetch"])
        self.assertEqual(self.remote_main(),self.main)

    def test_candidate_ancestor_ignores_unrelated_fetch_head(self):
        original=self.unrelated+"\t\tbranch unrelated of local-fixture\n"
        self.fetch_head.write_text(original)
        result=self.invoke(self.base)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.fetch_head.read_text(),original)
        self.assertEqual(self.calls(),["fetch"])
        self.assertEqual(self.git("rev-parse",self.MAIN_REF),self.main)
        self.assertEqual(self.git("rev-parse","HEAD"),self.main)
        self.assertEqual(self.remote_main(),self.main)

    def test_fetch_head_replaced_after_fetch_cannot_change_main_comparison(self):
        result=self.invoke(FIXTURE_REPLACE_FETCH_HEAD=self.unrelated)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.git("rev-parse","FETCH_HEAD"),self.unrelated)
        self.assertEqual(self.git("rev-parse",self.MAIN_REF),self.main)
        self.assertEqual(self.calls(),["fetch"])
        self.assertEqual(self.remote_main(),self.main)

    def test_ahead_candidate_runs_exact_qa_before_fast_forward_push(self):
        candidate=self.commit()
        result=self.invoke(candidate)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.calls(),["fetch","qa","push"])
        self.assertEqual((self.root/"qualified").read_text().strip(),candidate)
        self.assertEqual((self.root/"pub/request").read_text().strip(),candidate)
        self.assertFalse((self.root/"pub/bootstrap").exists())
        self.assertEqual(self.remote_main(),candidate)

    def test_failed_or_wrong_commit_qa_cannot_push(self):
        candidate=self.commit()
        for outcome in ("failed","wrong"):
            with self.subTest(outcome=outcome):
                result=self.invoke(candidate,FIXTURE_QA_RESULT=outcome)
                self.assertNotEqual(result.returncode,0)
                self.assertEqual(self.calls(),["fetch","qa"])
                self.assertFalse((self.root/"pub/bootstrap").exists())
                self.assertEqual(self.remote_main(),self.main)

    def test_divergent_candidate_stops_before_qa_and_push(self):
        candidate=self.git("commit-tree","HEAD^{tree}","-p",self.base,"-m","Divergent fixture")
        result=self.invoke(candidate)
        self.assertNotEqual(result.returncode,0)
        self.assertIn("main diverged",result.stderr)
        self.assertEqual(self.calls(),["fetch"])
        self.assertFalse((self.root/"pub/request").exists())
        self.assertEqual(self.remote_main(),self.main)

    def test_missing_commit_is_a_git_error_not_divergence(self):
        result=self.invoke("9"*40)
        self.assertNotEqual(result.returncode,0)
        self.assertIn("fatal:",result.stderr)
        self.assertNotIn("main diverged",result.stderr)
        self.assertEqual(self.calls(),["fetch"])
        self.assertFalse((self.root/"pub/request").exists())
        self.assertEqual(self.remote_main(),self.main)

    def test_failed_fetch_cannot_reuse_a_stale_private_ref(self):
        self.git("update-ref",self.MAIN_REF,self.main)
        self.git("remote","set-url","origin",str(self.root/"missing-remote.git"))
        result=self.invoke()
        self.assertNotEqual(result.returncode,0)
        self.assertEqual(self.git("rev-parse",self.MAIN_REF),self.main)
        self.assertEqual(self.calls(),["fetch"])
        self.assertFalse((self.root/"pub/request").exists())
        self.assertEqual(self.remote_main(),self.main)


class RegressionRunnerTests(unittest.TestCase):
    """Execute the real discovery/runner with only its process boundary mocked."""
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        for name in (
            "scripts/test-alpha.py", "scripts/test-client-roster-browser.cjs",
            "scripts/test-client-import-browser.mjs", "scripts/test-client-registration.mjs",
            "scripts/test-portable-runtime.mjs", "scripts/test-worker-navigation.mjs",
            "scripts/test-r5-monitor-import.py", "scripts/test-settings-sidebar-resize.cjs",
            "scripts/test-white-label-schema.py", "scripts/test-unused.txt",
            "tests/fixture.test.ts", "apps/control-plane/test-client-roster-browser.cjs",
            "apps/control-plane/test-fixture.mjs", "tools/oracle-receiver/test_receiver.py",
        ):
            file=self.root/name
            file.parent.mkdir(parents=True,exist_ok=True)
            file.write_text("Fixture entrypoint must not execute.\n")
        (self.root/"state").mkdir()
        spec=importlib.util.spec_from_file_location("regression_events_fixture",SCRIPTS/"oracle-deploy/events.py")
        self.events=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.events)

    def exercise(self,phase="pre",*,failed_path=None,timed_out=False,event_failure=False,record=True):
        self.calls=[]
        out,err=io.StringIO(),io.StringIO()
        env={"ORACLE_SCHEMA_PYTHON":"/fixture/schema-python"}
        if record:
            env.update(STATE_DIRECTORY=str(self.root/"state"),VITE_JUPITERBD_RELEASE_SHA=SHA)
        def invoke(command,**options):
            self.calls.append((list(command),dict(options)))
            if command[1]=="/usr/local/lib/jupiter-oracle-deploy/events.py":
                self.assertEqual(options,{"check":True})
                if event_failure:
                    raise subprocess.CalledProcessError(1,command)
                previous=os.umask(0o022)
                try:
                    self.events.record(*command[2:])
                finally:
                    os.umask(previous)
                return subprocess.CompletedProcess(command,0)
            if command[-1]==failed_path:
                if timed_out:
                    raise subprocess.TimeoutExpired(command,options["timeout"],
                        output=b"PRIVATE_FIXTURE_OUTPUT",stderr=b"PRIVATE_FIXTURE_ERROR\nunsafe")
                return subprocess.CompletedProcess(command,7)
            return subprocess.CompletedProcess(command,0)
        code=0
        with patch.object(Path,"cwd",return_value=self.root),patch.object(sys,"argv",["regressions.py",phase]),\
             patch.dict(os.environ,env,clear=True),patch("subprocess.run",side_effect=invoke),\
             contextlib.redirect_stdout(out),contextlib.redirect_stderr(err):
            try:
                runpy.run_path(str(SCRIPTS/"oracle-deploy/regressions.py"),run_name="__main__")
            except SystemExit as error:
                code=error.code
        return SimpleNamespace(returncode=code,stdout=out.getvalue(),stderr=err.getvalue(),calls=self.calls)

    def recorded(self):
        with sqlite3.connect(self.root/"state/events.db") as db:
            return db.execute("SELECT sha,stage,outcome,detail FROM events ORDER BY seq").fetchall()

    def test_complete_entrypoint_selection_and_exact_roster_budget(self):
        node=["node","--experimental-vm-modules"]
        result=self.exercise()
        self.assertEqual(result.returncode,0)
        self.assertEqual([command for command,_ in result.calls],[
            ["/fixture/schema-python","-I","scripts/test-white-label-schema.py"],
            node+["apps/control-plane/test-client-roster-browser.cjs"],
            node+["apps/control-plane/test-fixture.mjs"],
            [sys.executable,"scripts/test-alpha.py"],
            node+["scripts/test-client-roster-browser.cjs"],
            ["bash","scripts/oracle-deploy/chr-regression.sh"],
            node+["--test","tests/fixture.test.ts"],
            [sys.executable,"tools/oracle-receiver/test_receiver.py"],
            [sys.executable,"scripts/mikrotik/oracle-host-controller.py","--self-test"],
        ])
        self.assertEqual([options for _,options in result.calls],
            [{"timeout":1200}]*4+[{"timeout":1800}]+[{"timeout":1200}]*3+[{"check":True}])
        self.assertFalse((self.root/"state/events.db").exists())
        post=self.exercise("post")
        self.assertEqual(post.returncode,0)
        self.assertEqual([command for command,_ in post.calls],[node+[path] for path in (
            "scripts/test-client-import-browser.mjs", "scripts/test-client-registration.mjs",
            "scripts/test-portable-runtime.mjs", "scripts/test-worker-navigation.mjs")])
        self.assertTrue(all(options=={"timeout":1200} for _,options in post.calls))

    def test_roster_timeout_records_only_exact_path_and_deadline_then_stops(self):
        path="scripts/test-client-roster-browser.cjs"
        result=self.exercise(failed_path=path,timed_out=True)
        self.assertEqual(result.returncode,1)
        self.assertEqual(self.recorded(),[(SHA,"regression","failed",path+"/timeout-1800s")])
        self.assertEqual(result.stderr,"Regression deadline exceeded: "+path+"/timeout-1800s\n")
        self.assertNotIn("PRIVATE_FIXTURE",result.stdout+result.stderr)
        self.assertEqual(sum(command[-1]==path for command,_ in result.calls),1)
        self.assertEqual(len(result.calls),6)
        self.assertFalse(any("chr-regression.sh" in " ".join(command) or "--self-test" in command for command,_ in result.calls))

    def test_other_timeout_keeps_1200_seconds_and_stops_before_roster(self):
        path="scripts/test-white-label-schema.py"
        result=self.exercise(failed_path=path,timed_out=True)
        self.assertEqual(result.returncode,1)
        self.assertEqual(result.calls[0][1],{"timeout":1200})
        self.assertEqual(len(result.calls),2)
        self.assertEqual(self.recorded(),[(SHA,"regression","failed",path+"/timeout-1200s")])

    def test_nonzero_result_preserves_existing_failure_receipt(self):
        path="scripts/test-alpha.py"
        result=self.exercise(failed_path=path)
        self.assertEqual(result.returncode,1)
        self.assertEqual(result.stderr,"")
        self.assertEqual(self.recorded(),[(SHA,"regression","failed",path)])
        self.assertEqual(len(result.calls),5)

    def test_timeout_without_host_metadata_still_fails_without_retry(self):
        path="scripts/test-client-roster-browser.cjs"
        result=self.exercise(failed_path=path,timed_out=True,record=False)
        self.assertEqual(result.returncode,1)
        self.assertEqual(len(result.calls),5)
        self.assertEqual(sum(command[-1]==path for command,_ in result.calls),1)
        self.assertFalse((self.root/"state/events.db").exists())

    def test_event_writer_failure_cannot_continue_regressions(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.exercise(failed_path="scripts/test-client-roster-browser.cjs",timed_out=True,event_failure=True)
        self.assertEqual(len(self.calls),6)
        self.assertFalse(any("--self-test" in command for command,_ in self.calls))


class StorageVaultTests(unittest.TestCase):
    def setUp(self):
        spec=importlib.util.spec_from_file_location("storage_vault_fixture",SCRIPTS/"oracle-deploy/storage-vault.py")
        self.vault=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.vault)
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.path=self.root/"storage-vault-secrets"
        self.config=self.root/"wrangler.json"
        self.config.write_text(json.dumps({"name":"isp-erp","vars":{"EXISTING":"preserved"}}))
        owner=patch.object(self.vault,"ROOT_UID",os.geteuid())
        owner.start(); self.addCleanup(owner.stop)
        self.empty=patch.object(self.vault,"verify_first_provision")
        self.empty_check=self.empty.start(); self.addCleanup(self.empty.stop)

    def write(self,raw,mode=0o600):
        self.path.write_text(raw)
        self.path.chmod(mode)

    def test_creates_once_privately_without_output_or_rotation(self):
        out,err=io.StringIO(),io.StringIO()
        with contextlib.redirect_stdout(out),contextlib.redirect_stderr(err):
            self.vault.provision(self.path,"absent")
        raw=self.path.read_bytes()
        self.assertEqual(set(json.loads(raw)),{self.vault.KEY})
        self.assertRegex(json.loads(raw)[self.vault.KEY],r"^[a-f0-9]{64}$")
        self.assertEqual(self.path.stat().st_mode&0o777,0o600)
        self.assertEqual((out.getvalue(),err.getvalue()),("",""))
        self.empty_check.assert_called_once()
        with patch.object(self.vault.secrets,"token_hex",side_effect=AssertionError("must not rotate")):
            self.vault.provision(self.path,"absent")
            self.vault.provision(self.path,"present")
        self.assertEqual(self.path.read_bytes(),raw)
        self.empty_check.assert_called_once()

    def test_remote_secret_without_recovery_file_never_generates(self):
        with patch.object(self.vault.secrets,"token_hex",side_effect=AssertionError("must not generate")):
            with self.assertRaisesRegex(self.vault.VaultError,"recover the original"):
                self.vault.provision(self.path,"present")
        self.assertFalse(self.path.exists())
        self.empty_check.assert_not_called()

    def test_malformed_or_extra_secret_files_are_never_replaced_or_published(self):
        key=self.vault.KEY
        samples=("{}","not json",json.dumps({key:"a"*63}),json.dumps({key:4}),
                 json.dumps({key:"a"*64,"OTHER_SECRET":"do not upload"}),
                 '{"'+key+'":"'+("a"*64)+'","'+key+'":"'+("b"*64)+'"}',"x"*257)
        for raw in samples:
            with self.subTest(length=len(raw)):
                self.write(raw)
                for action in (lambda:self.vault.provision(self.path,"absent"),
                               lambda:self.vault.publish_mode(self.path,self.config,"absent")):
                    with self.assertRaises(self.vault.VaultError): action()
                self.assertEqual(self.path.read_text(),raw)
        self.empty_check.assert_not_called()

    def test_modes_links_and_parent_replacement_fail_closed(self):
        self.vault.provision(self.path,"absent")
        raw=self.path.read_bytes()
        self.path.chmod(0o644)
        with self.assertRaises(self.vault.VaultError): self.vault.validate_file(self.path,os.geteuid())
        self.path.chmod(0o600)
        linked=self.root/"alias"
        os.link(self.path,linked)
        with self.assertRaises(self.vault.VaultError): self.vault.validate_file(self.path,os.geteuid())
        linked.unlink(); self.path.unlink()
        linked.write_bytes(raw); linked.chmod(0o600)
        self.path.symlink_to(linked)
        with self.assertRaises(OSError): self.vault.provision(self.path,"absent")
        self.path.unlink()
        directory=self.root/"private"; directory.mkdir(mode=0o700)
        alias=self.root/"parent-link"; alias.symlink_to(directory,target_is_directory=True)
        with self.assertRaises(self.vault.VaultError): self.vault.provision(alias/"secret","absent")
        self.root.chmod(0o755)
        with self.assertRaises(self.vault.VaultError): self.vault.provision(self.path,"absent")
        self.root.chmod(0o700)

    def test_no_clobber_creation_race_preserves_winner(self):
        original_open=self.vault.os.open
        winner=json.dumps({self.vault.KEY:"b"*64}).encode()
        def race(path,flags,*args,**kwargs):
            if flags&os.O_CREAT:
                self.path.write_bytes(winner); self.path.chmod(0o600)
            return original_open(path,flags,*args,**kwargs)
        with patch.object(self.vault.os,"open",side_effect=race):
            with self.assertRaises(FileExistsError): self.vault.provision(self.path,"absent")
        self.assertEqual(self.path.read_bytes(),winner)

    def test_runtime_readonly_input_and_existing_remote_preservation(self):
        self.vault.provision(self.path,"absent")
        self.path.chmod(0o400)
        self.assertEqual(self.vault.publish_mode(self.path,self.config,"absent"),"upload")
        self.assertEqual(self.vault.publish_mode(self.path,self.config,"present"),"preserve")
        for cfg in ({"vars":{self.vault.KEY:"forbidden"}},
                    {"unsafe":{"bindings":[{"name":self.vault.KEY,"type":"plain_text"}]}},
                    {"r2_buckets":[{"binding":self.vault.KEY,"bucket_name":"wrong"}]}):
            self.config.write_text(json.dumps(cfg))
            with self.assertRaisesRegex(self.vault.VaultError,"must not shadow"):
                self.vault.publish_mode(self.path,self.config,"present")

    def test_systemd_named_publisher_acl_is_exact_for_file_and_directory(self):
        uid,undefined=61123,0xffffffff
        def acl(permission,service_uid=uid,group=0,other=0):
            return struct.pack("<I"+"HHI"*5,2,1,permission,undefined,2,permission,service_uid,
                               4,group,undefined,16,permission,undefined,32,other,undefined)
        for name in ("jupiter-oracle-deploy.service","jupiter-oracle-deploy-now.service"):
            base=Path("/run/credentials")/name
            with patch.dict(os.environ,{"CREDENTIALS_DIRECTORY":str(base)}),patch.object(self.vault.os,"geteuid",return_value=uid):
                for directory in (False,True):
                    permission=5 if directory else 4
                    info=SimpleNamespace(st_uid=0,st_mode=(stat.S_IFDIR|0o550) if directory else (stat.S_IFREG|0o440))
                    path=base if directory else base/"storage-vault-secrets"
                    with patch.object(self.vault.os,"getxattr",return_value=acl(permission)) as attribute:
                        self.assertTrue(self.vault.managed_systemd_acl(path,info,123,directory))
                        for bad in (acl(permission,uid+1),acl(permission,group=permission),acl(permission,other=permission),acl(permission)+b"extra",b""):
                            attribute.return_value=bad
                            self.assertFalse(self.vault.managed_systemd_acl(path,info,123,directory))
                        attribute.return_value=acl(permission)
                        self.assertFalse(self.vault.managed_systemd_acl(Path("/tmp/secret"),info,123,directory))
                        info.st_uid=uid
                        self.assertFalse(self.vault.managed_systemd_acl(path,info,123,directory))
                        info.st_uid=0
                        attribute.side_effect=OSError("no managed ACL")
                        self.assertFalse(self.vault.managed_systemd_acl(path,info,123,directory))

    def test_remote_metadata_and_first_use_read_are_fail_closed(self):
        settings={"bindings":[{"name":"DB","type":"d1","id":"1"*8+"-"+"1"*4+"-"+"1"*4+"-"+"1"*4+"-"+"1"*12}]}
        self.assertEqual(self.vault.binding_state(settings),"absent")
        for bad in ({},{"bindings":None},{"bindings":[None]},
                    {"bindings":[{"name":self.vault.KEY,"type":"plain_text"}]},
                    {"bindings":[{"name":self.vault.KEY,"type":"secret_text"}]*2}):
            with self.assertRaises(self.vault.VaultError): self.vault.binding_state(bad)
        self.empty.stop()
        calls=[]
        def read(path,sql=None):
            calls.append((path,sql))
            if sql is None:return settings
            self.assertEqual(sql,"SELECT EXISTS(SELECT 1 FROM settings WHERE key GLOB 'storage.provider.credentials.v1.*') AS present")
            return [{"success":True,"results":[{"present":0}]}]
        with patch.object(self.vault,"request",side_effect=read): self.vault.verify_first_provision()
        self.assertEqual(len(calls),2)
        for bad in ([{"success":True,"results":[{"present":1}]}],[],[{"results":[{"present":0}]}],
                    [{"success":True,"results":[{"present":False}]}]):
            with patch.object(self.vault,"request",side_effect=[settings,bad]):
                with self.assertRaises(self.vault.VaultError): self.vault.verify_first_provision()
        with patch.object(self.vault,"request",side_effect=OSError("offline")):
            with self.assertRaises(OSError): self.vault.remote_state()
        settings["bindings"].append({"name":self.vault.KEY,"type":"secret_text"})
        with patch.object(self.vault,"request",return_value=settings):
            with self.assertRaises(self.vault.VaultError): self.vault.verify_first_provision()

    def test_existing_ciphertext_or_failed_first_use_check_prevents_creation(self):
        self.empty_check.side_effect=self.vault.VaultError("original key recovery required")
        with patch.object(self.vault.secrets,"token_hex",side_effect=AssertionError("must not generate")):
            with self.assertRaises(self.vault.VaultError): self.vault.provision(self.path,"absent")
        self.assertFalse(self.path.exists())

    def test_valid_local_key_never_replaces_a_lost_remote_key_over_ciphertext(self):
        self.vault.provision(self.path,"absent")
        original=self.path.read_bytes()
        self.empty_check.side_effect=self.vault.VaultError("existing encrypted provider credentials")
        with self.assertRaises(self.vault.VaultError):
            self.vault.publish_mode(self.path,self.config,"absent")
        self.assertEqual(self.vault.publish_mode(self.path,self.config,"present"),"preserve")
        self.assertEqual(self.path.read_bytes(),original)

    def test_only_publishers_receive_key_after_owner_gate_and_release_lock(self):
        directory=SCRIPTS/"oracle-deploy"
        key_line="LoadCredential=storage-vault-secrets:/etc/jupiter-oracle-deploy/storage-vault-secrets.json"
        for name in ("jupiter-oracle-deploy.service","jupiter-oracle-deploy-now.service"):
            self.assertEqual((directory/name).read_text().count(key_line),1)
        for name in ("jupiter-oracle-qa.service","jupiter-oracle-schema.service"):
            self.assertNotIn("storage-vault",(directory/name).read_text())
        installer=(directory/"install.sh").read_text()
        self.assertLess(installer.index('verify_owner_design "$design_anchor"'),installer.index('storage-vault.py" provision'))
        self.assertLess(installer.index("flock 8"),installer.index('storage-vault.py" provision'))
        self.assertIn("events.py regressions.py storage-vault.py",installer)


class ReviewedMigrationTests(unittest.TestCase):
    ORIGINAL=("2026-11-29-staff-session-d1-authority.sql","2026-11-29-staff-passkey-recovery.sql",
              "2026-12-09-collector-host-control.sql")
    ADDITIONS=("2026-12-02-collector-automation.sql","2026-12-02-mikrotik-agent-operations.sql",
               "2026-12-03-vpn-node-registry.sql","2026-12-03-vpn-node-authorities.sql","2026-12-10-router-verification-clock.sql","2026-12-06-unified-configuration.sql",
               "2026-12-12-commercial-licenses.sql",
               "0102_zero_code_master_studio.sql","2026-12-13-zero-code-page-inspector.sql",
               "2026-12-20-bkash-tokenized-v2.sql","2026-12-20-bkash-v2-credential-controls.sql","2026-12-20-payment-suite.sql",
               "2026-12-22-worker-reliability.sql","2026-12-22-sms-logs.sql",
               "2026-12-24-portable-forensic-jobs.sql",
               "2026-12-28-activation-billing.sql","2026-12-28-pos-client-sales.sql")
    COMPAT="2026-12-24-sms-delivery-projection.sql"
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
        for name in self.ADDITIONS+(self.COMPAT,):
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
            CREATE TABLE customers(id INTEGER PRIMARY KEY,district TEXT,upazila TEXT,package_id,monthly_bill,billing_day,archived_at,status,billing_status,client_type,billing_start_month,connection_date,phone,email);
            CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,customer_id,package_id,amount,status,issue_date,due_date,notes,billing_period,billing_run_id);
            CREATE TABLE monthly_billing_settings(id INTEGER PRIMARY KEY,enabled,generation_mode,fixed_billing_day,invoice_due_day,notify_sms,notify_email);
            INSERT INTO monthly_billing_settings VALUES(1,1,'client_billing_date',1,5,0,0);
            CREATE TABLE inventory_pos_documents(id INTEGER PRIMARY KEY,tenant_id,kind);
            CREATE TABLE accounting_vouchers(id INTEGER PRIMARY KEY);
            CREATE TABLE accounting_journal_corrections(id INTEGER PRIMARY KEY,original_voucher_id,replacement_voucher_id);
            CREATE TABLE accounting_journal_documents(id INTEGER PRIMARY KEY,tenant_id,posted_on,reference,actor_id,net_minor,vat_minor,sd_minor,posting_sign,reversed_by_reference,kind);
            CREATE TABLE inventory_pos_lines(document_id,line_minor);
            CREATE TABLE settings(key TEXT PRIMARY KEY,value);
            CREATE TABLE invoice_generation_runs(id INTEGER PRIMARY KEY,run_id,billing_period,due_date,initiated_by_name,initiated_by_email,source,invoice_count,total_amount,sms_requested,email_requested);
            CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY,invoice_id,channel);
            CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY);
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

    def test_legacy_sms_requires_separate_ledger_and_readback(self):
        self.db.execute("CREATE TABLE sms_logs ( id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL, mobile TEXT NOT NULL, message TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'General' CHECK (category IN ('Due Reminder','Money Receipt','Payment Confirmation','General')), status TEXT NOT NULL DEFAULT 'Queued' CHECK (status IN ('Sent','Failed','Skipped','Queued')), provider_response TEXT, sent_at TEXT NOT NULL DEFAULT (datetime('now')) )")
        self.apply([n for n in self.ADDITIONS if n!=self.preflight.SMS_LOGS])
        self.invoke(before=True)
        with self.assertRaisesRegex(ValueError,"Unapplied migrations:.*sms-delivery-projection"):
            self.invoke()
        self.apply([self.COMPAT])
        self.invoke()
        self.assertTrue(any("FROM sms_delivery_projection LIMIT 0" in sql for sql in self.reads))
        self.db.execute("INSERT INTO d1_migrations(name) VALUES(?)",(self.preflight.SMS_LOGS,))
        with self.assertRaisesRegex(ValueError,"SMS ledger conflicts"):
            self.invoke()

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
        for name in self.ADDITIONS+(self.COMPAT,):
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

    def test_missing_activation_trigger_prevents_publish(self):
        self.apply(self.ADDITIONS)
        self.db.execute("DROP TRIGGER bill_on_first_activation")
        with self.assertRaisesRegex(ValueError,"client sale guards"):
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

    def test_master_release_pins_and_install_bundle(self):
        installer=(SCRIPTS/"oracle-deploy/install.sh").read_text()
        names=self.preflight.MASTER_SHA256
        for name in names:
            shutil.copyfile(SCRIPTS.parent/"migrations"/name,self.repo/"migrations"/name)
        candidate=self.commit()
        argv=["preflight.py",str(self.config),self.live,candidate,"--before-migrations"]
        with patch.object(sys,"argv",argv),patch.object(self.preflight,"request",self.request):
            self.preflight.main(master=True)
        begin=installer.index("verify_master_release_sql() {")
        function=installer[begin:installer.index("\n}\n",begin)+3]
        start=installer.index("for file in migrations/2026-12-22-bandwidth-buy.sql")
        loop=installer[start:installer.index("\ndone\n",start)+6]
        bundle=self.root/"master-bundle"
        (bundle/"migrations").mkdir(parents=True)
        script="set -Eeuo pipefail\nrepo=$1\nsha=$2\nbundle=$3\n"+function+"\nverify_master_release_sql\n"+loop
        def install(sha):
            return subprocess.run([shutil.which("bash") or r"C:\Program Files\Git\bin\bash.exe","-c",script,"fixture",self.repo.as_posix(),sha,bundle.as_posix()],capture_output=True,timeout=90)
        self.assertEqual(install(candidate).returncode,0)
        self.assertEqual({p.name for p in (bundle/"migrations").iterdir()},set(names))
        first=next(iter(names))
        path=self.repo/"migrations"/first
        path.write_bytes(path.read_bytes()+b"\n-- tampered\n")
        amended=self.commit()
        self.assertNotEqual(install(amended).returncode,0)
        with patch.object(sys,"argv",[argv[0],argv[1],argv[2],amended,argv[4]]),patch.object(self.preflight,"request",self.request):
            with self.assertRaisesRegex(ValueError,"Reviewed migration digest differs"):
                self.preflight.main(master=True)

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
        expected=set(self.TOOLS)|{"migrations/"+n for n in self.ORIGINAL+self.ADDITIONS+(self.COMPAT,)}
        self.assertEqual({p.relative_to(bundle).as_posix() for p in bundle.rglob("*") if p.is_file()},expected)
        for name in expected:
            self.assertEqual((bundle/name).read_bytes(),(self.repo/name).read_bytes())
        shutil.rmtree(bundle)
        for name in self.ADDITIONS+(self.COMPAT,):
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
