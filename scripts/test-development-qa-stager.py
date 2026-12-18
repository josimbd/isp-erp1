"""Owner-stager tests; no provisioned key, external socket or production path."""
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
TENANT="owner_standalone"
INSTALLATION="fixture"
SECRET="d"*40


def module(name,file):
    spec=importlib.util.spec_from_file_location(name,ROOT/file)
    loaded=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


stage_receipt=module("dev_qa_stager","scripts/development-qa/stage_receipt.py")


def provision_fixture(home):
    key=home/"ephemeral-fixture.pem"
    os.umask(0o077)
    subprocess.run(["/usr/bin/openssl","genpkey","-algorithm","Ed25519","-out",key],check=True)
    key.chmod(0o600)
    public=subprocess.check_output(["/usr/bin/openssl","pkey","-in",key,"-pubout","-outform","DER"])
    directory=home/"receiver"
    directory.mkdir()
    directory.chmod(0o2750)
    return key,directory,public[-32:].hex()


class ReceiptStageTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name)
        self.key,self.directory,self.pin=provision_fixture(self.home)
        self.now=time.time_ns()//1000000
        self.candidate="f"*40
        self.receipt={"lane":"development-only","tenant":TENANT,"installation":INSTALLATION,
            "candidate":self.candidate,"attempt":2,"observed_at_ms":self.now-1000,
            "checks":[{"id":"billing-date-modes","status":"Reused Evidence","evidence_attempt":1},
                      {"id":"pop-security","status":"FAIL"}]}

    def stage(self,receipt=None,pin=None):
        raw=json.dumps(receipt if receipt is not None else self.receipt).encode()
        return stage_receipt.stage(raw,TENANT,INSTALLATION,self.candidate,pin or self.pin,
                                  self.key,self.directory,uid=os.getuid(),now=self.now)

    def test_real_signature_atomic_stage_and_no_replacement_by_stale_snapshot(self):
        self.assertEqual(self.stage()["status"],"staged")
        path=self.directory/"receipt.json"
        original=path.read_bytes()
        self.assertEqual(path.stat().st_mode&0o777,0o640)
        self.assertEqual(self.stage()["status"],"unchanged")
        with self.assertRaises(ValueError):
            self.stage({**self.receipt,"observed_at_ms":self.now-1200})
        self.assertEqual(path.read_bytes(),original)
        self.assertEqual(self.stage({**self.receipt,"observed_at_ms":self.now-800})["status"],"staged")
        self.assertNotEqual(path.read_bytes(),original)

    def test_cannot_retarget_a_signed_plan_for_same_candidate(self):
        plan={"mode":"smart","base_sha":"b"*40,"module":None}
        first={**self.receipt,"development_plan":plan}
        self.assertEqual(self.stage(first)["status"],"staged")
        with self.assertRaises(ValueError):
            self.stage({**first,"observed_at_ms":self.now-500,"development_plan":{**plan,"mode":"quick"}})
        self.assertEqual(self.stage({**first,"observed_at_ms":self.now-500})["status"],"staged")

    def test_wrong_scope_key_or_lineage_and_unsafe_slots_fail_closed(self):
        variants=[{**self.receipt,"tenant":"foreign"},{**self.receipt,"lane":"canonical"},
            {**self.receipt,"raw_log":"private"},
            {**self.receipt,"checks":[{"id":"billing-date-modes","status":"Reused Evidence","evidence_attempt":2},
                                     self.receipt["checks"][1]]}]
        for receipt in variants:
            with self.assertRaises(ValueError):
                self.stage(receipt)
        with self.assertRaises(ValueError):
            self.stage(pin="0"*64)
        alias=self.directory/"receipt.json"
        unrelated=self.home/"unchanged"
        unrelated.write_text("protected")
        alias.symlink_to(unrelated)
        with self.assertRaises(OSError):
            self.stage()
        self.assertEqual(unrelated.read_text(),"protected")
        self.assertTrue(alias.is_symlink())


def serve_fixture():
    with tempfile.TemporaryDirectory() as tmp:
        home=Path(tmp)
        key,directory,pin=provision_fixture(home)
        runner=module("dev_qa_runner","scripts/development-qa/runner.py")
        sha=subprocess.check_output(["git","-C",ROOT,"rev-parse","HEAD"],text=True).strip()
        archive=home/(sha+".tar")
        archive.write_bytes(subprocess.check_output(["git","-C",ROOT,"archive",sha,"--",*sorted(runner.FILES)]))
        import hashlib
        approvals=home/"approvals.json"
        approvals.write_text(json.dumps({"feat/fixture":{"sha":sha,"archive_sha256":hashlib.sha256(archive.read_bytes()).hexdigest(),
          "development_plan":{"base_sha":"b"*40,"mode":"smart","module":None,
                              "changed_files":["app/lib/billing-eligibility.ts"]}}}))
        runner.resource_headroom=lambda _path:None
        with contextlib.closing(runner.connect(home)) as connection:
            assert runner.enqueue(connection,"feat/fixture",sha,approvals)=="queued"
            assert runner.run_next(connection,home,home,approvals)=="passed"
            raw=json.dumps(runner.project_development_receipt(connection,sha,TENANT,INSTALLATION),
                           sort_keys=True,separators=(",",":")).encode()
        result=stage_receipt.stage(raw,TENANT,INSTALLATION,sha,pin,key,directory,uid=os.getuid(),now=time.time_ns()//1000000)
        assert result["status"]=="staged"
        receipt_path=directory/"receipt.json"
        target=receipt_path.stat()
        real_fstat=os.fstat
        def fstat(fd):
            info=real_fstat(fd)
            if (info.st_dev,info.st_ino)==(target.st_dev,target.st_ino):
                return SimpleNamespace(st_uid=0,st_mode=info.st_mode,st_size=info.st_size)
            return info
        env={"COLLECTOR_TOKEN":"fixture-ingestion-token",
             "COLLECTOR_DEVELOPMENT_QA_READ_TOKEN":SECRET,
             "COLLECTOR_DEVELOPMENT_QA_RECEIPT_FILE":str(receipt_path)}
        with patch.dict(os.environ,env):
            receiver=module("fixture_dev_qa_receiver","tools/oracle-receiver/app/receiver.py")
            class Quiet(receiver.Handler):
                def log_message(self, *_args):
                    pass
            with receiver.ThreadingHTTPServer(("127.0.0.1",0),Quiet) as server,patch.object(receiver.os,"fstat",side_effect=fstat):
                print(json.dumps({"port":server.server_port,"pin":pin,"candidate":sha}),flush=True)
                server.serve_forever()


if __name__=="__main__":
    if sys.argv[1:]==["--serve"]:
        signal.signal(signal.SIGTERM,lambda *_args:sys.exit(0))
        serve_fixture()
    else:
        unittest.main()
