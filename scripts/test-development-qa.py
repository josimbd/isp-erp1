import fcntl
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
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
        # Keep unit scheduling deterministic on a shared CPU; headroom decisions
        # have their own focused tests rather than assuming real host load.
        resources=patch.object(runner,"resource_headroom",return_value=None)
        self.headroom=resources.start()
        self.addCleanup(resources.stop)
        self.root=Path(self.tmp.name)
        self.approvals=self.root/"approved.json"
        self.connection=runner.connect(self.root)
        self.addCleanup(self.connection.close)
        self.sha=subprocess.check_output(["git","-C",str(ROOT),"rev-parse","HEAD"],text=True).strip()
        self.archive=self.root/(self.sha+".tar")
        self.archive.write_bytes(subprocess.check_output(["git","-C",str(ROOT),"archive","--format=tar",self.sha,"--",*sorted(runner.FILES)]))
        self.write_approval()
    def write_approval(self,plan=None):
        entry={"sha":self.sha,"archive_sha256":hashlib.sha256(self.archive.read_bytes()).hexdigest()}
        if plan is not None:
            entry["development_plan"]=plan
        if self.approvals.exists():
            self.approvals.chmod(0o600)
        self.approvals.write_text(json.dumps({"feat/approved":entry}))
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
    def test_resource_pressure_keeps_existing_job_queued_without_claiming(self):
        self.assertEqual(self.enqueue(),"queued")
        self.headroom.return_value="memory"
        self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"deferred_resources_memory")
        report=runner.receipt(self.connection,self.sha)
        self.assertEqual(report["status"],"queued")
        self.assertIsNone(report["started"])
        self.assertEqual(report["checks"],[])
        self.headroom.return_value=None
        self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")

    def test_public_projection_is_minimal_exact_and_distinguishes_pending(self):
        self.assertEqual(self.enqueue(),"queued")
        pending=runner.project_development_receipt(self.connection,self.sha,"fixtureTenant","fixtureNode")
        self.assertEqual([row["status"] for row in pending["checks"]],["Pending","Pending"])
        self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        result=runner.project_development_receipt(self.connection,self.sha,"fixtureTenant","fixtureNode")
        self.assertEqual(result["candidate"],self.sha)
        self.assertEqual(result["lane"],"development-only")
        self.assertEqual([row["status"] for row in result["checks"]],["PASS","PASS"])
        self.assertEqual(set(result),{"lane","tenant","installation","candidate","attempt","observed_at_ms","checks"})
        self.assertTrue(all(set(row)=={"id","status"} for row in result["checks"]))
        with self.assertRaises(ValueError):
            runner.project_development_receipt(self.connection,self.sha,"../other","fixtureNode")
        with self.assertRaises(ValueError):
            runner.project_development_receipt(self.connection,"0"*40,"fixtureTenant","fixtureNode")

    def planned(self,paths,mode="smart",module=None):
        return {"base_sha":"b"*40,"mode":mode,"module":module,"changed_files":paths}

    def test_approved_plan_executes_only_selected_smoke_and_projects_not_applicable(self):
        self.write_approval(self.planned(["app/routes/pop.$section.tsx"],"module","pop-security-smoke"))
        self.assertEqual(self.enqueue(),"queued")
        pending=runner.project_development_receipt(self.connection,self.sha,"fixtureTenant","fixtureNode")
        self.assertEqual([row["status"] for row in pending["checks"]],["Not Applicable","Pending"])
        original=runner.check
        with patch.object(runner,"check",wraps=original) as run:
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        self.assertEqual([c.args[0] for c in run.call_args_list],[runner.TESTS[1]])
        report=runner.receipt(self.connection,self.sha)
        self.assertEqual((report["development_mode"],report["tests_expected"]),("module",1))
        self.assertEqual(report["development_plan"],self.planned(["app/routes/pop.$section.tsx"],"module","pop-security-smoke"))
        outcome=runner.project_development_receipt(self.connection,self.sha,"fixtureTenant","fixtureNode")
        self.assertEqual([row["status"] for row in outcome["checks"]],["Not Applicable","PASS"])
        self.assertEqual(outcome["development_plan"],{"mode":"module","base_sha":"b"*40,"module":"pop-security-smoke"})
        self.assertNotIn("changed_files",json.dumps(outcome))
        self.assertFalse((self.root/"qualified").exists())

    def test_approval_change_does_not_retarget_a_queued_or_interrupted_job(self):
        self.write_approval(self.planned(["app/routes/pop.$section.tsx"],"quick"))
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(runner.claim(self.connection,owned_worker=True)["status"],"running")
        self.write_approval(self.planned(["app/lib/billing-eligibility.ts"],"quick"))
        with patch.object(runner,"check") as run:
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"blocked")
            run.assert_not_called()
        with self.assertRaisesRegex(ValueError,"plan changed"):
            runner.retry(self.connection,self.sha,self.approvals)

    def test_unmapped_and_canonical_or_inconsistent_plans_cannot_enter_dev_queue(self):
        for plan in (self.planned(["app/lib/db.ts"]),self.planned(["scripts/development-qa/runner.py"]),
                     self.planned(["app/routes/pop.$section.tsx"],"canonical"),
                     self.planned(["app/routes/pop.$section.tsx"],"module","billing-date-modes"),
                     self.planned(["app/routes/pop.$section.tsx"],"module",[])):
            self.write_approval(plan)
            with self.assertRaises(ValueError):
                self.enqueue()

    def test_approval_duplicate_fields_fail_closed(self):
        original=self.approvals.read_text()
        self.approvals.chmod(0o600)
        self.approvals.write_text(original[:-1]+',"feat/approved":{}}')
        with self.assertRaisesRegex(ValueError,"Duplicate"):
            self.enqueue()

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

    def test_live_worker_cannot_be_reaped_and_stale_checkpoint_is_kept(self):
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(runner.claim(self.connection)["status"],"running")
        first={"test":runner.TESTS[0],"result":"passed","exit":0}
        self.connection.execute("UPDATE jobs SET started=?,checks=?",
                                (int(time.time())-601,json.dumps([first])))
        lock=self.root/"worker.lock"
        lock.touch(mode=0o600)
        with lock.open("rb+") as held:
            fcntl.flock(held,fcntl.LOCK_EX|fcntl.LOCK_NB)
            self.assertIsNone(runner.run_next(self.connection,self.root,self.root,self.approvals))
            receipt=runner.receipt(self.connection,self.sha)
            self.assertEqual(receipt["status"],"running")
            self.assertEqual(receipt["checks"],[first])
        self.assertIsNone(runner.run_next(self.connection,self.root,self.root,self.approvals))
        receipt=runner.receipt(self.connection,self.sha)
        self.assertEqual(receipt["status"],"blocked")
        self.assertEqual(receipt["checks"][0],first)
        self.assertEqual(receipt["checks"][1]["result"],"blocked")

    def test_worker_lock_refuses_symlink(self):
        self.assertEqual(self.enqueue(),"queued")
        lock=self.root/"worker.lock"
        lock.symlink_to(self.approvals)
        with self.assertRaises(OSError):
            runner.run_next(self.connection,self.root,self.root,self.approvals)
        self.assertEqual(runner.receipt(self.connection,self.sha)["status"],"queued")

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
        def check(name,_,__,**kwargs):
            self.connection.execute("UPDATE jobs SET status='blocked' WHERE sha=?",(self.sha,))
            return {"test":name,"result":"passed","exit":0}
        with patch.object(runner,"check",side_effect=check):
            with self.assertRaisesRegex(ValueError,"lease changed"):
                runner.run_next(self.connection,self.root,self.root,self.approvals)
        self.assertEqual(runner.receipt(self.connection,self.sha)["status"],"blocked")

    def test_explicit_retry_preserves_prior_receipt_and_rechecks_approval(self):
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(runner.cancel(self.connection,self.sha),"cancelled")
        old=runner.receipt(self.connection,self.sha)
        self.assertIsNone(runner.run_next(self.connection,self.root,self.root,self.approvals))
        self.assertEqual(self.enqueue(),"existing")
        self.assertEqual(runner.retry(self.connection,self.sha,self.approvals),"queued")
        with self.assertRaisesRegex(ValueError,"completed failed or blocked"):
            runner.retry(self.connection,self.sha,self.approvals)
        self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        self.assertEqual(runner.receipt(self.connection,self.sha,attempt=1),old)
        self.assertEqual(runner.receipt(self.connection,self.sha)["attempt"],2)
        with self.assertRaisesRegex(ValueError,"completed failed or blocked"):
            runner.retry(self.connection,self.sha,self.approvals)

    def failed_attempt_with_real_first_pass(self):
        self.assertEqual(self.enqueue(),"queued")
        original=runner.check
        def run(test, cwd, cancelled, **kwargs):
            if test==runner.TESTS[1]:
                return {"test":test,"result":"failed","exit":2}
            return original(test,cwd,cancelled,**kwargs)
        with patch.object(runner,"check",side_effect=run):
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"failed")

    def test_retry_reuses_only_valid_exact_pass(self):
        self.failed_attempt_with_real_first_pass()
        self.assertEqual(runner.retry(self.connection,self.sha,self.approvals),"queued")
        original=runner.check
        with patch.object(runner,"check",wraps=original) as run:
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        self.assertEqual([c.args[0] for c in run.call_args_list],[runner.TESTS[1]])
        first=runner.receipt(self.connection,self.sha)["checks"][0]
        self.assertEqual((first["result"],first["evidence_attempt"]),("reused_evidence",1))
        self.assertNotIn("evidence_digest",first)
        self.assertEqual(runner.receipt(self.connection,self.sha,attempt=1)["status"],"failed")
        self.assertFalse((self.root/"qualified").exists())

    def test_changed_environment_invalidates_reuse(self):
        self.failed_attempt_with_real_first_pass()
        self.assertEqual(runner.retry(self.connection,self.sha,self.approvals),"queued")
        original=runner.check
        with patch.object(runner,"evidence_context",return_value="9"*64), patch.object(runner,"check",wraps=original) as run:
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        self.assertEqual([c.args[0] for c in run.call_args_list],list(runner.TESTS))

    def test_corrupt_receipt_cannot_be_reused(self):
        self.failed_attempt_with_real_first_pass()
        evidence=json.loads(self.connection.execute("SELECT checks FROM jobs").fetchone()["checks"])
        evidence[0]["stdout"]+="bad"
        self.connection.execute("UPDATE jobs SET checks=?",(json.dumps(evidence),))
        self.assertEqual(runner.retry(self.connection,self.sha,self.approvals),"queued")
        original=runner.check
        with patch.object(runner,"check",wraps=original) as run:
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        self.assertEqual([c.args[0] for c in run.call_args_list],list(runner.TESTS))

    def test_worker_process_loss_resumes_without_repeating_verified_case(self):
        self.assertEqual(self.enqueue(),"queued")
        # Run a real disposable worker as a separate process. Its second case
        # has not started when we kill it; the first receipt has been committed.
        marker=self.root/"worker-at-checkpoint"
        helper="""
import importlib.util,signal,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location("qa",sys.argv[1])
qa=importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
state,approvals,marker=map(Path,sys.argv[2:5])
original=qa.check
def run(test,*args,**kwargs):
    if test==qa.TESTS[1]:
        marker.touch(exist_ok=False)
        signal.pause()
    return original(test,*args,**kwargs)
qa.check=run
qa.resource_headroom=lambda _:None
qa.run_next(qa.connect(state),state,state,approvals)
"""
        with subprocess.Popen([sys.executable,"-I","-B","-c",helper,str(Path(runner.__file__)),
                               str(self.root),str(self.approvals),str(marker)]) as proc:
            try:
                deadline=time.monotonic()+8
                while not marker.exists() and proc.poll() is None and time.monotonic()<deadline:
                    time.sleep(.025)
                self.assertTrue(marker.exists(),"disposable worker never reached its committed checkpoint")
                self.assertIsNone(runner.run_next(self.connection,self.root,self.root,self.approvals))
                self.assertEqual(len(runner.receipt(self.connection,self.sha)["checks"]),1)
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait(timeout=2)
        original=runner.check
        with patch.object(runner,"check",wraps=original) as run:
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")
        self.assertEqual([c.args[0] for c in run.call_args_list],[runner.TESTS[1]])
        recovered=runner.receipt(self.connection,self.sha)
        self.assertEqual(recovered["attempt"],2)
        self.assertEqual(recovered["checks"][0]["result"],"reused_evidence")
        self.assertEqual(runner.receipt(self.connection,self.sha,attempt=1)["status"],"blocked")
        self.assertFalse((self.root/"qualified").exists())

    def test_interrupted_cancelled_job_does_not_resume(self):
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(runner.claim(self.connection,owned_worker=True)["status"],"running")
        self.assertEqual(runner.cancel(self.connection,self.sha),"cancel_requested")
        with patch.object(runner,"check") as run:
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"blocked")
            run.assert_not_called()
        self.assertEqual(runner.receipt(self.connection,self.sha)["attempt"],1)

    def test_interruption_limit_stops_without_running_a_test(self):
        self.assertEqual(self.enqueue(),"queued")
        self.assertEqual(runner.claim(self.connection,owned_worker=True)["status"],"running")
        with patch.object(runner,"MAX_AUTO_RECOVERY_ATTEMPTS",0), patch.object(runner,"check") as run:
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"blocked")
            run.assert_not_called()
        self.assertEqual(runner.receipt(self.connection,self.sha)["status"],"blocked")

    def test_running_cancel_cannot_be_reported_as_pass(self):
        self.assertEqual(self.enqueue(),"queued")
        observed=[]
        def check(name,_,is_cancelled,**kwargs):
            observed.append(name)
            self.assertEqual(runner.receipt(self.connection,self.sha)["status"],"running")
            self.assertEqual(runner.cancel(self.connection,self.sha),"cancel_requested")
            self.assertTrue(is_cancelled())
            return {"test":name,"result":"passed","exit":0}
        with patch.object(runner,"check",side_effect=check):
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"blocked")
        self.assertEqual(observed,[runner.TESTS[0]])
        self.assertEqual(runner.receipt(self.connection,self.sha)["checks"][-1]["result"],"cancelled")

    def test_running_progress_is_visible_without_private_output(self):
        self.assertEqual(self.enqueue(),"queued")
        def check(name,_,__,**kwargs):
            if name==runner.TESTS[1]:
                interim=runner.receipt(self.connection,self.sha)
                self.assertEqual(interim["status"],"running")
                self.assertEqual(interim["tests_expected"],2)
                self.assertEqual(interim["checks"],[{"test":runner.TESTS[0],"result":"passed","exit":0}])
            return {"test":name,"result":"passed","exit":0,"stdout":"private fixture"}
        with patch.object(runner,"check",side_effect=check):
            self.assertEqual(runner.run_next(self.connection,self.root,self.root,self.approvals),"passed")

    def test_cancellation_terminates_only_the_disposable_test_process(self):
        case=self.root/"slow-fixture.py"
        case.write_text("import time\ntime.sleep(20)\n")
        start=time.monotonic()
        observed=runner.check(case.name,self.root,lambda:time.monotonic()-start>0.2)
        self.assertEqual((observed["exit"],observed["result"]),(125,"cancelled"))
        self.assertLess(observed["duration_ms"],3000)


class DevelopmentResourceTest(unittest.TestCase):
    def test_low_disk_fails_admission_before_other_probes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(runner,"MIN_FREE_STATE",2**90):
            self.assertEqual(runner.resource_headroom(Path(tmp)),"disk")

    def test_unavailable_state_defers(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(runner.resource_headroom(Path(tmp)/"missing"),"unknown")


class DevelopmentImpactPlanTest(unittest.TestCase):
    def test_smart_selects_reviewed_test_only_and_never_marks_it_passed(self):
        paths=["scripts/development-qa/runner.py","scripts/test-development-qa.py"]
        result=runner.impact_plan(paths)
        self.assertEqual(result["mode"],"smart")
        self.assertEqual(result["required_lane"],"targeted-development")
        self.assertEqual(result["selected_tests"],[{"path":paths[1],"reason":"development-qa","status":"pending"}])
        self.assertFalse(result["release_qualified"])

    def test_unknown_shared_dependency_escalates_even_in_quick_mode(self):
        for mode in ("smart","quick"):
            result=runner.impact_plan(["scripts/development-qa/runner.py","app/lib/db.ts"],mode)
            self.assertEqual(result["required_lane"],"extended-or-full")
            self.assertEqual(result["unmapped_files"],["app/lib/db.ts"])
            self.assertFalse(result["release_qualified"])

    def test_full_canonical_and_module_do_not_share_qualification(self):
        paths=["scripts/development-qa/runner.py"]
        self.assertEqual(runner.impact_plan(paths,"full")["required_lane"],"extended-or-full")
        self.assertEqual(runner.impact_plan(paths,"canonical")["required_lane"],"canonical-release")
        self.assertFalse(runner.impact_plan(paths,"canonical")["release_qualified"])
        self.assertEqual(runner.impact_plan(paths,"module","wrong")["required_lane"],"extended-or-full")
        self.assertEqual(runner.impact_plan([],"module","development-qa")["required_lane"],"targeted-development")

    def test_no_diff_and_invalid_diff_never_pass(self):
        self.assertEqual(runner.impact_plan([])["status"],"not_applicable")
        with self.assertRaises(ValueError):
            runner.impact_plan(["../unsafe"])
        with self.assertRaises(ValueError):
            runner.impact_git("main","3"*40)

    def test_real_git_diff_selects_exact_known_smoke_case(self):
        with tempfile.TemporaryDirectory() as directory:
            repo=Path(directory)
            def git(*args):
                return subprocess.check_output(["git","-C",repo,*args],text=True).strip()
            git("init","-q")
            git("-c","user.name=fixture","-c","user.email=fixture@example.invalid","commit","--allow-empty","-qm","base")
            base=git("rev-parse","HEAD")
            source=repo/"app/lib/billing-eligibility.ts"
            source.parent.mkdir(parents=True)
            source.write_text("export const fixture=1;")
            git("add",str(source))
            git("-c","user.name=fixture","-c","user.email=fixture@example.invalid","commit","-qm","candidate")
            candidate=git("rev-parse","HEAD")
            projected=subprocess.check_output([sys.executable,"-I","-B",runner.__file__,"plan",base,candidate,
                                               "--archive-sha256","f"*64],cwd=repo,text=True)
            item=json.loads(projected)
            self.assertEqual(item["sha"],candidate)
            self.assertEqual(runner.plan_tests(runner.canonical_plan(item["development_plan"],candidate)),(runner.TESTS[0],))

    def test_actual_git_readonly_planning_and_unknown_history(self):
        sha=subprocess.check_output(["git","rev-parse","HEAD"],text=True,cwd=ROOT).strip()
        self.assertEqual(runner.impact_git(sha,sha)["status"],"not_applicable")
        fallback=runner.impact_git("0"*40,sha)
        self.assertEqual(fallback["required_lane"],"extended-or-full")
        self.assertFalse(fallback["release_qualified"])

if __name__=="__main__":
    unittest.main()
