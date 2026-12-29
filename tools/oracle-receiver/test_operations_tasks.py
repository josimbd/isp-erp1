"""Test the actual transactional task interface with temporary SQLite only."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest

# Exercise app/operations_tasks.py with a temporary SQLite file and no worker connections.
from app.operations_tasks import FallbackBlocked, FallbackObservation, OperationsTasks, Principal, TaskConflict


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
               files=(), depends_on=(), worker="worker-a", fallback_worker=None, fallback_workers=()):
        return self.tasks.submit(self.owner,task,"request-"+task,kind,module,resources,files,depends_on,worker=worker,fallback_worker=fallback_worker,fallback_workers=fallback_workers)

    def snapshot(self,task,candidate,**changes):
        values=dict(worker=candidate,context_digest=self.tasks.transfer_observation_context(self.owner,task,candidate),
            observed_at_ms=self.now,readiness="ready",permission="authorized",cost="zero_incremental_cost",
            evidence="receipt:local-verifier")
        values.update(changes)
        return FallbackObservation(**values)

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
        with self.assertRaisesRegex(FallbackBlocked,"unknown"):
            self.tasks.handover(self.owner,"handover","worker-b","receipt:clean-checkpoint")
        adopted=self.tasks.handover(self.owner,"handover","worker-b","receipt:clean-checkpoint",1000,
            observation=self.snapshot("handover","worker-b"))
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
        new=self.tasks.claim_clean_failover(self.other,"clean","receipt:clean",
            observations=[self.snapshot("clean","worker-b")])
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

    def test_order_chain_readiness_cost_and_history(self):
        third=Principal("tenant-a","test-installation","worker","worker-c")
        fourth=Principal("tenant-a","test-installation","worker","worker-d")
        self.submit("ordered",fallback_workers=["worker-b","worker-c","worker-d"])
        with self.assertRaises(TaskConflict): self.submit("ordered",fallback_workers=["worker-c","worker-b","worker-d"])
        with self.assertRaises(ValueError): self.submit("duplicates",fallback_workers=["worker-b","worker-b"])
        lease=self.tasks.claim(self.worker,"ordered")
        self.tasks.yield_clean(self.worker,lease,"receipt:checkpoint-one")
        third_ready=self.snapshot("ordered","worker-c")
        for evidence,blocked in [
            ([], "unknown"),
            ([self.snapshot("ordered","worker-b",permission="authorization_required")], "authorization_required"),
            ([self.snapshot("ordered","worker-b",observed_at_ms=self.now-30_001)], "unknown"),
            ([self.snapshot("ordered","worker-b",observed_at_ms=self.now+1)], "unknown"),
            ([self.snapshot("ordered","worker-b",cost="nonzero")], "nonzero_cost"),
            ([self.snapshot("ordered","worker-b",cost="unknown")], "unknown"),
            ([self.snapshot("ordered","worker-b",evidence="https://invalid/token")], "unknown"),
            ([self.snapshot("ordered","worker-b",context_digest="f"*64)], "unknown"),
            ([self.snapshot("ordered","worker-b")], "higher_priority_ready"),
        ]:
            with self.assertRaises(FallbackBlocked) as caught:
                self.tasks.claim_clean_failover(third,"ordered","receipt:checkpoint-one",observations=[*evidence,third_ready])
            self.assertEqual(caught.exception.code,blocked)
            self.assertEqual(self.tasks.status(self.owner,"ordered")["state"],"paused")
            self.assertEqual(self.tasks.transfer_history(self.owner,"ordered"),[])
        unavailable=self.snapshot("ordered","worker-b",readiness="unavailable",cost="unknown")
        lease2=self.tasks.claim_clean_failover(third,"ordered","receipt:checkpoint-one",observations=[unavailable,third_ready])
        self.assertEqual(lease2.generation,2)
        self.tasks.yield_clean(third,lease2,"receipt:checkpoint-two")
        with self.assertRaises(FallbackBlocked) as caught:
            self.tasks.claim_clean_failover(self.other,"ordered","receipt:checkpoint-two",observations=[third_ready])
        self.assertEqual(caught.exception.code,"unknown")
        lease3=self.tasks.claim_clean_failover(fourth,"ordered","receipt:checkpoint-two",
            observations=[self.snapshot("ordered","worker-d")])
        self.assertEqual(lease3.generation,3)
        history=self.tasks.transfer_history(self.owner,"ordered")
        self.assertEqual([(row["attempt"],row["old_worker"],row["new_worker"],row["ordinal"],row["reason"])
            for row in history],[(1,"worker-a","worker-c",2,"clean_yield"),(2,"worker-c","worker-d",3,"clean_yield")])
        self.assertEqual(history[0]["skipped"],'[[1,"worker-b","receipt:local-verifier"]]')
        with self.assertRaises(PermissionError): self.tasks.transfer_history(third,"ordered")
        self.assertNotIn("https://invalid/token"," ".join(self.db.iterdump()))

    def test_preexisting_single_fallback_port_still_works(self):
        self.submit("legacy",fallback_worker="worker-b")
        self.db.execute("DELETE FROM ai_ops_fallback_policy_v1 WHERE task_id='legacy'")
        self.db.commit()
        l=self.tasks.claim(self.worker,"legacy")
        self.tasks.yield_clean(self.worker,l,"receipt:legacy")
        self.assertEqual(self.tasks.claim_clean_failover(self.other,"legacy","receipt:legacy",
            observations=[self.snapshot("legacy","worker-b")]).worker,"worker-b")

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

    def test_concurrent_fallback_has_one_transfer_receipt(self):
        self.submit("race",fallback_workers=["worker-b"])
        initial=self.tasks.claim(self.worker,"race")
        self.tasks.yield_clean(self.worker,initial,"receipt:race-checkpoint")
        evidence=self.snapshot("race","worker-b")
        gate=Barrier(2)
        def attempt():
            with closing(sqlite3.connect(self.path)) as db:
                store=self.open(db)
                gate.wait(timeout=5)
                try:
                    return store.claim_clean_failover(self.other,"race","receipt:race-checkpoint",observations=[evidence])
                except FallbackBlocked:
                    return None
        with ThreadPoolExecutor(max_workers=2) as workers:
            a,b=workers.submit(attempt),workers.submit(attempt)
            self.assertEqual(sum(item is not None for item in (a.result(timeout=10),b.result(timeout=10))),1)
        self.assertEqual(len(self.tasks.transfer_history(self.owner,"race")),1)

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
