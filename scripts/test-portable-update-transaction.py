#!/usr/bin/env python3
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

source=Path(__file__).resolve().parents[1]/"tools"/"portable-installer"/"update-transaction.py"
spec=importlib.util.spec_from_file_location("update_transaction",source)
tx=importlib.util.module_from_spec(spec)
spec.loader.exec_module(tx)
OLD, NEW, UNKNOWN=("sha256:"+c*64 for c in "abc")


class Runtime:
    """Real child process with fixed program, no shell or image data mounts."""
    def __init__(self,outcomes):
        self.outcomes=outcomes
        self.calls=[]

    def reconcile_and_check(self,digest,deadline):
        self.calls.append(digest)
        status=self.outcomes[digest]
        child=subprocess.run([sys.executable,"-c","import sys;sys.exit(int(sys.argv[1]))",str(status)],
                             timeout=max(0.001,deadline-time.monotonic()),capture_output=True)
        return child.returncode == 0


class TransactionTests(unittest.TestCase):
    def setUp(self):
        d=tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.state=Path(d.name)
        self.write_active(OLD)
        self.approved=lambda _base,_next,_deadline:True

    def write_active(self,value):
        p=self.state/tx.ACTIVE
        p.write_text(json.dumps({"image":value}))
        p.chmod(0o600)

    def active(self):
        return json.loads((self.state/tx.ACTIVE).read_text())["image"]

    def apply(self,runtime,admission=None):
        return tx.apply(self.state,OLD,NEW,admission=admission or self.approved,runtime=runtime)

    def test_healthy_candidate_commits(self):
        runtime=Runtime({NEW:0})
        self.assertEqual(self.apply(runtime),"activated")
        self.assertEqual(self.active(),NEW)
        self.assertEqual(runtime.calls,[NEW])
        self.assertIsNone(tx.recover(self.state,runtime))

    def test_failed_candidate_recovers_prior_runtime(self):
        runtime=Runtime({NEW:1,OLD:0})
        self.assertEqual(self.apply(runtime),"rolled-back")
        self.assertEqual(self.active(),OLD)
        self.assertEqual(runtime.calls,[NEW,OLD])
        self.assertFalse((self.state/tx.PENDING).exists())

    def test_same_rejected_digest_is_fenced_before_readmission(self):
        runtime=Runtime({NEW:1,OLD:0,UNKNOWN:0})
        self.assertEqual(self.apply(runtime),"rolled-back")
        self.assertEqual(tx.retry_disposition(self.state,NEW),"rejected-image")
        def forbidden(*_args):
            self.fail("Blocked digest invoked admission")
        with self.assertRaisesRegex(ValueError,"Previously rejected image"):
            self.apply(runtime,forbidden)
        self.assertEqual(runtime.calls,[NEW,OLD])
        self.assertEqual(tx.apply(self.state,OLD,UNKNOWN,admission=self.approved,runtime=runtime),"activated")
        self.assertEqual(self.active(),UNKNOWN)

    def test_rejection_receipt_survives_interruption_before_pending_removal(self):
        runtime=Runtime({NEW:1,OLD:0})
        with patch.object(tx.Journal,"forget",side_effect=OSError("fixture interrupted commit")):
            with self.assertRaises(OSError):
                self.apply(runtime)
        self.assertEqual(tx.retry_disposition(self.state,NEW),"pending-recovery")
        path=self.state/("rejected-"+NEW[7:]+".json")
        old_record=path.read_bytes()
        self.assertEqual(tx.recover(self.state,runtime),"rolled-back")
        self.assertEqual(path.read_bytes(),old_record)
        self.assertEqual(tx.retry_disposition(self.state,NEW),"rejected-image")

    def test_failed_rollback_readiness_keeps_pending(self):
        runtime=Runtime({NEW:1,OLD:1})
        with self.assertRaisesRegex(ValueError,"Rollback health not confirmed"):
            self.apply(runtime)
        self.assertEqual(self.active(),OLD)
        with self.assertRaisesRegex(ValueError,"must be recovered"):
            self.apply(runtime)
        runtime.outcomes[OLD]=0
        self.assertEqual(tx.recover(self.state,runtime),"rolled-back")

    def test_actual_child_death_after_switch_recovers(self):
        code="""
import importlib.util,os,sys
s=importlib.util.spec_from_file_location("tx",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
class Kill:
 def reconcile_and_check(self,*args): os._exit(42)
m.apply(sys.argv[2],sys.argv[3],sys.argv[4],admission=lambda *a:True,runtime=Kill())
"""
        r=subprocess.run([sys.executable,"-c",code,str(source),str(self.state),OLD,NEW],check=False)
        self.assertEqual(r.returncode,42)
        self.assertEqual(self.active(),NEW)
        self.assertTrue((self.state/tx.PENDING).exists())
        runtime=Runtime({OLD:0})
        self.assertEqual(tx.recover(self.state,runtime),"rolled-back")
        self.assertEqual(self.active(),OLD)
        self.assertEqual(runtime.calls,[OLD])

    def test_denied_or_stale_admission_never_begins_switch(self):
        runtime=Runtime({})
        with self.assertRaisesRegex(ValueError,"withheld"):
            self.apply(runtime,lambda *_:False)
        self.assertFalse((self.state/tx.PENDING).exists())
        self.write_active(UNKNOWN)
        with self.assertRaisesRegex(ValueError,"stale admission"):
            self.apply(runtime)
        self.assertEqual(runtime.calls,[])

    def test_competing_transaction_and_malformed_state_fail_closed(self):
        runtime=Runtime({})
        with tx.locked(self.state):
            with self.assertRaises(BlockingIOError):
                self.apply(runtime)
        corrupt=self.state/tx.PENDING
        corrupt.write_text("null")
        corrupt.chmod(0o600)
        with self.assertRaisesRegex(ValueError,"Invalid journal"):
            self.apply(runtime)
        self.assertEqual(self.active(),OLD)

    def test_pending_never_overwrites_unexpected_or_protected_state(self):
        with tx.locked(self.state) as journal:
            journal.write(tx.PENDING,{"from":OLD,"to":NEW})
        self.write_active(UNKNOWN)
        with self.assertRaisesRegex(ValueError,"Unexpected active"):
            tx.recover(self.state,Runtime({}))
        self.assertEqual(self.active(),UNKNOWN)
        sensitive=self.state/"unrelated"
        sensitive.write_text("fixture data that must remain unchanged")
        (self.state/tx.ACTIVE).unlink()
        (self.state/tx.ACTIVE).symlink_to(sensitive)
        with self.assertRaises(OSError):
            tx.recover(self.state,Runtime({}))
        self.assertEqual(sensitive.read_text(),"fixture data that must remain unchanged")


if __name__=="__main__":
    unittest.main()
