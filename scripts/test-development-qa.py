import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parent.parent
spec=importlib.util.spec_from_file_location("development_runner",ROOT/"scripts/development-qa/runner.py")
runner=importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

class DevelopmentQueueTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.approvals=self.root/"approved.json"
        self.connection=runner.connect(self.root)
        self.addCleanup(self.connection.close)
        self.sha=subprocess.check_output(["git","-C",str(ROOT),"rev-parse","HEAD"],text=True).strip()
        self.archive=self.root/(self.sha+".tar")
        self.archive.write_bytes(subprocess.check_output(["git","-C",str(ROOT),"archive","--format=tar",self.sha,"--",*sorted(runner.FILES)]))
        self.write_approval()
    def write_approval(self):
        self.approvals.write_text(json.dumps({"feat/approved":{"sha":self.sha,"archive_sha256":hashlib.sha256(self.archive.read_bytes()).hexdigest()}}))
        self.approvals.chmod(0o444)
    def enqueue(self):
        return runner.enqueue(self.connection,"feat/approved",self.sha,self.approvals)
    def test_exact_pinned_offline_suite(self):
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(self.enqueue(),"existing")
        self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        row=self.connection.execute("SELECT status,checks FROM jobs").fetchone()
        self.assertEqual(row["status"],"passed")
        checks=json.loads(row["checks"])
        self.assertEqual([x["test"] for x in checks],list(runner.TESTS))
        self.assertTrue(all(x["exit"]==0 and x["duration_ms"]>=0 for x in checks))
        self.assertIsNone(runner.run_next(self.connection,self.root,self.root,self.approvals))
        self.assertFalse((self.root/"qualified").exists())
    def test_unapproved_ref_and_forged_archive(self):
        with self.assertRaises(ValueError):
            runner.enqueue(self.connection,"../main",self.sha,self.approvals)
        with self.assertRaises(ValueError):
            runner.enqueue(self.connection,"feat/approved","0"*40,self.approvals)
        self.assertEqual(self.enqueue(),"queued")
        self.archive.write_bytes(b"invalid")
        self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"blocked")
    def test_unsafe_tar_member(self):
        buff=io.BytesIO()
        with tarfile.open(fileobj=buff,mode="w",format=tarfile.PAX_FORMAT,pax_headers={"comment":self.sha}) as t:
            unsafe=tarfile.TarInfo("../escape")
            unsafe.size=1
            t.addfile(unsafe,io.BytesIO(b"x"))
        self.archive.write_bytes(buff.getvalue())
        self.approvals.chmod(0o644)
        self.write_approval()
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"blocked")
        self.assertFalse((self.root.parent/"escape").exists())
    def test_stale_claim_blocks_without_replay(self):
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(runner.claim(self.connection)["status"],"running")
        self.assertIsNone(runner.claim(self.connection))
        self.connection.execute("UPDATE jobs SET started=?",(int(time.time())-601,))
        self.assertIsNone(runner.claim(self.connection))
        self.assertEqual(self.connection.execute("SELECT status FROM jobs").fetchone()["status"],"blocked")

    def test_receipt_metadata_is_default_and_excerpt_is_opt_in(self):
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        result=runner.receipt(self.connection,self.sha)
        full=runner.receipt(self.connection,self.sha,include_local_logs=True)
        self.assertEqual(result["status"],"passed")
        self.assertRegex(result["archive_digest"],r"^[a-f0-9]{64}$")
        for summary,private in zip(result["checks"],full["checks"],strict=True):
            self.assertNotIn("stdout",summary)
            self.assertIn("stdout",private)
            self.assertRegex(summary["stdout_excerpt_sha256"],r"^[a-f0-9]{64}$")
        self.assertEqual(runner.receipt(self.connection,"1"*40)["status"],"unknown")

    def test_admission_budget_preserves_existing_receipts(self):
        with patch.object(runner,"MAX_RECEIPTS",0):
            with self.assertRaisesRegex(ValueError,"evidence storage"):
                self.enqueue()
        with patch.object(runner,"MAX_DATABASE",1):
            with self.assertRaisesRegex(ValueError,"evidence storage"):
                self.enqueue()
        self.assertEqual(self.enqueue(),"queued")
        with patch.object(runner,"MAX_RECEIPTS",0):
            self.assertEqual(self.enqueue(),"existing")
        self.assertEqual(self.connection.execute("SELECT count(*) FROM jobs").fetchone()[0],1)

    def test_cannot_return_pass_after_losing_lease(self):
        self.assertEqual(self.enqueue(),"queued")
        def check(name,_):
            self.connection.execute("UPDATE jobs SET status='blocked' WHERE sha=?",(self.sha,))
            return {"test":name,"result":"passed","exit":0}
        with patch.object(runner,"check",side_effect=check):
            with self.assertRaisesRegex(ValueError,"lease changed"):
                runner.run_next(self.connection,self.root,self.root,self.approvals)
        self.assertEqual(runner.receipt(self.connection,self.sha)["status"],"blocked")

if __name__=="__main__":
    unittest.main()
