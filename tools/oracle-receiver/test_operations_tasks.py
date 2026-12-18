"""Test the actual transactional task interface with temporary SQLite only."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest

from app.operations_tasks import OperationsTasks, Principal, TaskConflict


class OperationsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "tasks.sqlite"
        self.now = 100_000
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.tasks = self.open(self.db)
        self.owner = Principal("tenant-a","test-installation","owner","erp-owner")
        self.worker = Principal("tenant-a","test-installation","worker","worker-a")
        self.other = Principal("tenant-a","test-installation","worker","worker-b")

    def open(self, db):
        return OperationsTasks(db,"tenant-a","test-installation",lambda:self.now)

    def submit(self, task, *, kind="backup_verify", module="backup", resources=("bucket-a",),
               files=(), depends_on=(), worker="worker-a", fallback_worker=None):
        return self.tasks.submit(self.owner,task,"request-"+task,kind,module,resources,files,depends_on,worker=worker,fallback_worker=fallback_worker)

    def test_scope_owner_dedup_and_evidence(self):
        self.assertEqual(self.submit("safe-job",resources=("z","a")),"safe-job")
        self.assertEqual(self.submit("safe-job",resources=("a","z")),"safe-job")
        with self.assertRaises(TaskConflict): self.submit("safe-job",resources=("changed",))
        with self.assertRaises(PermissionError):
            self.tasks.submit(self.worker,"bad","bad","backup_verify","backup",["store"],worker="worker-a")
        with self.assertRaises(ValueError): self.submit("bad",kind="arbitrary_shell")
        with self.assertRaises(ValueError): self.submit("bad",files=("app/../../private",))
        with self.assertRaises(ValueError): self.submit("bad",files=("/etc/config",))
        with self.assertRaises(ValueError): self.submit("bad",files=("app/.ssh/id",))
        with self.assertRaises(ValueError): self.submit("bad",files=("app/file;command",))
        with self.assertRaises(ValueError): self.submit("bad",module="release")
        outsider=Principal("tenant-b","test-installation","owner","erp-owner")
        with self.assertRaises(PermissionError): self.tasks.status(outsider,"safe-job")
        with self.assertRaises(PermissionError): self.tasks.status(self.other,"safe-job")
        with self.assertRaises(PermissionError):
            with closing(sqlite3.connect(self.path)) as db:
                OperationsTasks(db,"tenant-b","test-installation",lambda:self.now)
        lease=self.tasks.claim(self.worker,"safe-job")
        with self.assertRaises(ValueError): self.tasks.record_checkpoint(self.worker,lease,"https://secret/?token=leak")
        self.tasks.record_checkpoint(self.worker,lease,"sha256:"+"a"*64)
        self.assertEqual(self.tasks.status(self.owner,"safe-job")["evidence"],"sha256:"+"a"*64)
        self.assertNotIn("token=leak"," ".join(self.db.iterdump()))

    def test_dependencies_and_lock_dimensions(self):
        self.submit("backup",files=("app/backup",))
        self.submit("storage",kind="provider_receipt_review",module="storage",resources=("other-store",),
                    files=("app/backup/read.py",),worker="worker-b")
        self.submit("health",kind="host_health_review",module="health",resources=("bucket-a",),worker="worker-b")
        self.submit("other-backup",resources=("independent-store",),worker="worker-b")
        self.submit("release",kind="release_candidate_review",module="release",resources=("another-host",),
                    depends_on=("backup",),worker="worker-b")
        with self.assertRaises(TaskConflict): self.submit("no-exist",depends_on=("missing",))
        with self.assertRaises(ValueError): self.submit("loop",depends_on=("loop",))
        with self.assertRaisesRegex(TaskConflict,"dependencies"): self.tasks.claim(self.other,"release")
        lease=self.tasks.claim(self.worker,"backup")
        for task in ("storage","health","other-backup"):
            with self.assertRaisesRegex(TaskConflict,"locked"): self.tasks.claim(self.other,task)
        self.tasks.finish(self.worker,lease,"succeeded","receipt:fixture-backup-result")
        self.assertEqual(self.tasks.claim(self.other,"release").worker,"worker-b")
        self.assertEqual(self.tasks.claim(self.other,"storage").worker,"worker-b")
        self.submit("failed-prereq",kind="host_health_review",module="health",resources=("host-b",))
        f=self.tasks.claim(self.worker,"failed-prereq")
        self.tasks.finish(self.worker,f,"failed","receipt:fixture-health-result")
        self.submit("dependent",depends_on=("failed-prereq",))
        with self.assertRaisesRegex(TaskConflict,"dependencies"): self.tasks.claim(self.worker,"dependent")

    def test_expiry_review_and_clean_checkpoint_handover(self):
        self.submit("handover")
        self.submit("competitor",worker="worker-b")
        lease=self.tasks.claim(self.worker,"handover",1000)
        self.now += 500
        new_lease=self.tasks.renew(self.worker,lease,1000)
        with self.assertRaises(TaskConflict): self.tasks.finish(self.worker,lease,"succeeded","receipt:stale")
        with self.assertRaises(TaskConflict): self.tasks.handover(self.owner,"handover","worker-b","receipt:not-yielded")
        self.tasks.yield_clean(self.worker,new_lease,"receipt:clean-checkpoint")
        with self.assertRaises(TaskConflict): self.tasks.claim(self.other,"competitor")
        with self.assertRaises(TaskConflict): self.tasks.handover(self.owner,"handover","worker-b","receipt:wrong-checkpoint")
        with self.assertRaises(PermissionError): self.tasks.handover(self.other,"handover","worker-b","receipt:clean-checkpoint")
        adopted=self.tasks.handover(self.owner,"handover","worker-b","receipt:clean-checkpoint",1000)
        self.assertGreater(adopted.generation,new_lease.generation)
        with self.assertRaises(TaskConflict): self.tasks.record_checkpoint(self.worker,new_lease,"receipt:stale")
        self.now=adopted.until_ms
        with self.assertRaises(TaskConflict): self.tasks.finish(self.other,adopted,"succeeded","receipt:expired")
        with self.assertRaises(TaskConflict): self.tasks.claim(self.other,"competitor")
        self.tasks.recover_expired(self.owner,"handover")
        self.assertEqual(self.tasks.status(self.owner,"handover")["state"],"review_required")
        with self.assertRaises(TaskConflict): self.tasks.claim(self.other,"competitor")
        with self.assertRaises(TaskConflict): self.tasks.handover(self.owner,"handover","worker-a","receipt:clean-checkpoint")
        self.tasks.resolve(self.owner,"handover","failed","receipt:reviewed-no-further-work")
        self.tasks.claim(self.other,"competitor")
        with closing(sqlite3.connect(self.path)) as db:
            after_restart=self.open(db).status(self.owner,"handover")
        self.assertEqual(after_restart["state"],"failed")
        self.assertEqual(after_restart["evidence"],"receipt:reviewed-no-further-work")

    def test_preapproved_failover_only_from_clean_checkpoint(self):
        self.submit("clean",fallback_worker="worker-b")
        with self.assertRaises(TaskConflict): self.submit("clean",fallback_worker="another")
        lease=self.tasks.claim(self.worker,"clean")
        with self.assertRaises(TaskConflict): self.tasks.claim_clean_failover(self.other,"clean","receipt:clean")
        self.tasks.yield_clean(self.worker,lease,"receipt:clean")
        with self.assertRaises(TaskConflict): self.tasks.claim_clean_failover(self.other,"clean","receipt:wrong")
        new=self.tasks.claim_clean_failover(self.other,"clean","receipt:clean")
        self.assertGreater(new.generation,lease.generation)
        with self.assertRaises(TaskConflict): self.tasks.record_checkpoint(self.worker,lease,"receipt:stale")
        self.tasks.finish(self.other,new,"succeeded","receipt:confirmed")
        self.submit("held",fallback_worker="worker-b")
        unknown=self.tasks.claim(self.worker,"held")
        self.tasks.hold_for_review(self.worker,unknown,"receipt:uncertain")
        with self.assertRaises(TaskConflict): self.tasks.claim_clean_failover(self.other,"held","receipt:uncertain")
        self.submit("expired",kind="host_health_review",module="health",resources=("other-host",),fallback_worker="worker-b")
        expiry=self.tasks.claim(self.worker,"expired",1000)
        self.now=expiry.until_ms
        with self.assertRaises(TaskConflict): self.tasks.claim_clean_failover(self.other,"expired","receipt:uncertain")

    def test_explicit_uncertainty_holds_without_waiting_for_expiry(self):
        self.submit("first")
        self.submit("next",worker="worker-b")
        lease=self.tasks.claim(self.worker,"first")
        self.tasks.hold_for_review(self.worker,lease,"receipt:unknown-outcome")
        self.assertEqual(self.tasks.status(self.owner,"first")["state"],"review_required")
        with self.assertRaises(TaskConflict): self.tasks.finish(self.worker,lease,"failed","receipt:stale")
        with self.assertRaises(TaskConflict): self.tasks.claim(self.other,"next")
        self.tasks.resolve(self.owner,"first","succeeded","receipt:confirmed-readback")
        self.assertEqual(self.tasks.claim(self.other,"next").worker,"worker-b")

    def test_concurrent_workers_cannot_both_acquire_scope(self):
        self.submit("same-a")
        self.submit("same-b",worker="worker-b")
        gate=Barrier(2)
        def attempt(actor, name):
            with closing(sqlite3.connect(self.path)) as db:
                store=self.open(db)
                gate.wait(timeout=5)
                try: return store.claim(actor,name)
                except TaskConflict: return None
        with ThreadPoolExecutor(max_workers=2) as workers:
            a=workers.submit(attempt,self.worker,"same-a")
            b=workers.submit(attempt,self.other,"same-b")
            results=[a.result(timeout=10),b.result(timeout=10)]
        self.assertEqual(sum(result is not None for result in results),1)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM ai_ops_tasks_v1 WHERE state='running'").fetchone()[0],1)


if __name__ == "__main__":
    unittest.main()
