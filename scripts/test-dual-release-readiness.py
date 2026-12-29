"""Offline tests of the dual readiness entrypoint and release gates."""
import hashlib
import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("dual", Path(__file__).with_name("dual-release-readiness.py"))
dual = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dual)
m = dual.mirror
FIXTURE = dict(source="a"*40, tree="b"*40, mirror="c"*40,
               primary_deployment="11111111-2222-3333-4444-555555555555",
               primary_version="22222222-3333-4444-5555-666666666666",
               commercial_account=m.COMMERCIAL, commercial_worker=dual.COMMERCIAL_WORKER,
               commercial_predecessor=dual.STAGING_VERSION, ci={"build": 1, "preflight": 2, "full": 3})


def seal(plan):
    raw = json.dumps(plan)
    return raw, hashlib.sha256(raw.encode()).hexdigest()


def provider(path, skipped=False, mismatched=False):
    run_id = int(path.split("/runs/")[1].split("/")[0])
    key = next(k for k, n in FIXTURE["ci"].items() if n == run_id)
    workflow, expected = dual.CHECKS[key]
    if "/jobs?" in path:
        rows = [{"name": name, "status": "completed", "conclusion": "success",
                 "head_sha": FIXTURE["source"], "steps": [
                     {"name": step, "status": "completed", "conclusion": "skipped" if skipped else "success"}
                     for step in sorted(steps)]} for name, steps in expected.items()]
        return {"jobs": rows, "total_count": len(rows)}
    return {"id": run_id, "path": workflow, "head_sha": "d"*40 if mismatched else FIXTURE["source"],
            "head_branch": "main", "repository": {"id": m.SOURCE_ID}, "head_repository": {"id": m.SOURCE_ID},
            "status": "completed", "conclusion": "success", "event": "workflow_dispatch", "run_attempt": 1}


class DualTests(unittest.TestCase):
    def test_manifest_exact_digest(self):
        raw, digest = seal(FIXTURE)
        self.assertEqual(dual.approval(raw, digest), FIXTURE)
        for plan in (dict(FIXTURE, commercial_account=m.PRIMARY), dict(FIXTURE, deploy_command="anything"),
                     dict(FIXTURE, ci={"build": 1})):
            with self.assertRaises(m.Blocked):
                dual.approval(*seal(plan))
        with self.assertRaises(m.Blocked):
            dual.approval(raw + " ", digest)

    def test_full_qa_requires_exact_jobs_and_steps(self):
        dual.verify_ci(provider, FIXTURE)
        for kwargs in ({"skipped": True}, {"mismatched": True}):
            with self.assertRaises(m.Blocked):
                dual.verify_ci(lambda p: provider(p, **kwargs), FIXTURE)

    def test_entrypoint_even_complete_checks_cannot_publish(self):
        raw, digest = seal(FIXTURE)
        env = {"GITHUB_REPOSITORY": m.SOURCE, "GITHUB_REPOSITORY_ID": str(m.SOURCE_ID),
               "GITHUB_REF": "refs/heads/main", "GITHUB_REF_PROTECTED": "true",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_SHA": FIXTURE["source"],
               "ERP_DUAL_REVIEW_ENABLED": "true", "ERP_DUAL_APPROVAL_JSON": raw,
               "ERP_DUAL_APPROVAL_SHA256": digest, "ERP_DUAL_PRIMARY_READ": "read1",
               "ERP_DUAL_COMMERCIAL_READ": "read2", "ERP_DUAL_OLD_REPO_READ": "read3",
               "ERP_DUAL_CI_READ": "read4"}
        live = (FIXTURE["primary_deployment"], FIXTURE["primary_version"], FIXTURE["source"])
        with patch.dict(dual.os.environ, env, clear=True), patch.object(dual, "verify_ci") as ci, \
                patch.object(dual, "verify_source") as source, patch.object(m, "live_release", return_value=live), \
                patch.object(m, "verify_target_interlocks"), patch.object(m, "verify_build_interlocks"), \
                patch.object(dual, "verify_staging") as staging, patch.object(m, "request") as network:
            self.assertEqual(dual.main(), 1)
            ci.assert_called_once()
            source.assert_called_once()
            staging.assert_called_once()
            network.assert_not_called()
        with patch.dict(dual.os.environ, dict(env, ERP_DUAL_COMMERCIAL_READ="read1"), clear=True), \
                patch.object(dual, "verify_ci") as ci:
            self.assertEqual(dual.main(), 1)
            ci.assert_not_called()

    def test_staging_identity_proof_and_wrong_db(self):
        def cf(path, wrong=False):
            if "/deployments?" in path:
                return {"deployments":[{"versions":[{"percentage":100,"version_id":dual.STAGING_VERSION}]}]}, {}
            if "/versions/" in path:
                return {"id":dual.STAGING_VERSION}, {}
            if "/d1/database/" in path:
                return {"uuid":"wrong" if wrong else dual.COMMERCIAL_DB,"name":"joslink-commercial-db"}, {}
            if "/kv/namespaces" in path:
                return [{"id":dual.COMMERCIAL_KV}], {}
            if "/r2/buckets/" in path:
                return {"name":path.rsplit("/",1)[1]}, {}
            if path.endswith("/subdomain"):
                return {"enabled":False,"previews_enabled":False}, {}
            raise AssertionError(path)
        dual.verify_staging(cf, FIXTURE)
        with self.assertRaises(m.Blocked):
            dual.verify_staging(lambda path: cf(path, True), FIXTURE)

    def test_default_off_and_no_publish_workflow(self):
        workflow = (Path(__file__).resolve().parents[1] / ".github/workflows/dual-release-readiness.yml").read_text()
        for forbidden in ("wrangler", "pull_request", "push:", "schedule:", "contents: write"):
            self.assertNotIn(forbidden, workflow)
        self.assertIn("vars.ERP_DUAL_REVIEW_ENABLED == 'true'", workflow)

if __name__ == "__main__":
    unittest.main(verbosity=2)
