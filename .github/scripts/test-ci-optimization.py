import datetime as dt
import importlib.util
import io
import os
import urllib.error
import json
import pathlib
import subprocess
import tempfile
import textwrap
import unittest
from unittest.mock import patch


def load(name):
    spec = importlib.util.spec_from_file_location(name, pathlib.Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


qa = load("qa-tree-proof")
cache = load("npm-cache-budget")
release = load("release-checkpoint")
NOW = dt.datetime(2026, 12, 29, tzinfo=dt.timezone.utc)
MAIN, TREE, BASE, HEAD, TESTED = [x * 40 for x in "abcde"]


def fixture():
    pr = {"number": 8, "merged_at": NOW.isoformat(), "merge_commit_sha": MAIN,
          "base": {"ref": "main", "repo": {"full_name": qa.REPO}}, "head": {"sha": HEAD, "repo": {"full_name": qa.REPO}}}
    run = {"id": 77, "run_attempt": 2, "event": "pull_request", "status": "completed",
           "conclusion": "success", "head_sha": HEAD, "updated_at": NOW.isoformat(),
           "repository": {"full_name": qa.REPO, "id": 42}, "head_repository": {"full_name": qa.REPO, "id": 42},
           "pull_requests": [{"number": 8}]}
    build = {**run, "id": 76}
    full = [{"id": i, "name": n, "conclusion": "success", "status": "completed",
             "run_id": 77, "run_attempt": 2, "head_sha": HEAD}
            for i, n in enumerate(sorted(qa.FULL_JOBS | {qa.PROOF_JOB, "smart / selected (all)"}), 100)]
    preflight = next(j for j in full if j["name"] == "ERP preflight")
    preflight["steps"] = [{"name": n, "status": "completed", "conclusion": "success"}
                          for n in ("Fast preflight before path selection", "Select changed paths", "Run isolated checks")]
    browser = next(j for j in full if j["name"] == qa.BROWSER_JOB)
    browser["run_attempt"] = 1
    browser["steps"] = [{"name": n, "status": "completed", "conclusion": "success"} for n in qa.BROWSER_STEPS]
    artifact = {"id": 900, "name": "client-roster-visual-review-77-1", "size_in_bytes": 3_000_000,
                "digest": "sha256:" + "a"*64, "expired": False, "expires_at": (NOW+dt.timedelta(days=30)).isoformat(),
                "workflow_run": {"id": 77, "repository_id": 42, "head_repository_id": 42, "head_sha": HEAD}}
    proof_job = next(j for j in full if j["name"] == qa.PROOF_JOB)
    proof = {"repo": qa.REPO, "pr": 8, "head": HEAD, "base": BASE, "tree": TREE,
             "run": 77, "attempt": 2, "tested": TESTED,
             "artifact": {"id": 900, "attempt": 1, "digest": artifact["digest"], "size": artifact["size_in_bytes"]}}
    commit = {"sha": TESTED, "tree": {"sha": TREE}, "parents": [{"sha": BASE}, {"sha": HEAD}]}
    build_jobs = [{"id": 1, "run_id": 76, "run_attempt": 2, "head_sha": HEAD, "name": "build", "conclusion": "success", "status": "completed"}]
    def get(path, raw=False):
        if path == f"/commits/{MAIN}/pulls?per_page=100":
            return [pr]
        if path.startswith("/actions/workflows/validate.yml/runs?"):
            return {"workflow_runs": [build], "total_count": 1}
        if path.startswith("/actions/workflows/preflight-check.yml/runs?"):
            return {"workflow_runs": [run], "total_count": 1}
        if path == "/actions/runs/76/jobs?filter=latest&per_page=100":
            return {"jobs": build_jobs, "total_count": len(build_jobs)}
        if path == "/actions/runs/77/jobs?filter=latest&per_page=100":
            return {"jobs": full, "total_count": len(full)}
        if path == "/actions/runs/77/artifacts?per_page=100":
            return {"artifacts": [artifact], "total_count": 1}
        if path == f"/actions/jobs/{proof_job['id']}/logs":
            return "2026-12-29T00:00:00Z " + qa.MARKER + json.dumps(proof) + "\n"
        if path == f"/git/commits/{TESTED}":
            return commit
        raise AssertionError(path)
    return get, pr, run, full, proof, commit, build_jobs


class CIOptimization(unittest.TestCase):
    def check(self, get):
        return qa.verify(get, MAIN, TREE, [BASE, HEAD], NOW)

    def test_cache_inventory_diagnostics(self):
        with patch.dict(os.environ, {"GITHUB_REPOSITORY": cache.TARGET, "GH_TOKEN": "synthetic-token"}):
            error = urllib.error.HTTPError("https://example.invalid", 403, "fixture", {}, None)
            with patch.object(cache.urllib.request, "urlopen", side_effect=error):
                with self.assertRaises(cache.CacheInventoryError) as caught:
                    cache.usage()
                self.assertEqual((caught.exception.endpoint, caught.exception.status), ("storage-limit", "HTTP 403"))
            with patch.object(cache.urllib.request, "urlopen", side_effect=[io.BytesIO(b'{"max_cache_size_gb": 10}'), io.BytesIO(b'{"active_caches_size_in_bytes": 123}')]):
                self.assertEqual(cache.usage(), 123)
            with patch.object(cache.urllib.request, "urlopen", return_value=io.BytesIO(b'{"max_cache_size_gb": 11}')):
                with self.assertRaises(cache.CacheInventoryError):
                    cache.usage()

    def test_prove_stale_event_base_requires_authenticated_current_identity(self):
        event = {"number":8,"base":{"ref":"main","sha":BASE},"head":{"sha":HEAD,"repo":{"full_name":qa.REPO}}}
        current = {"ref":"refs/heads/main","object":{"sha":MAIN}}
        pr = {"number":8,"state":"open","base":{"ref":"main","repo":{"full_name":qa.REPO}},
              "head":{"sha":HEAD,"repo":{"full_name":qa.REPO}},"merge_commit_sha":TESTED}
        commit = {"sha":TESTED,"tree":{"sha":TREE},"parents":[{"sha":MAIN},{"sha":HEAD}]}
        comparison = {"status":"ahead","ahead_by":4,"behind_by":0,"base_commit":{"sha":BASE},"merge_base_commit":{"sha":BASE}}
        def get(path):
            return {"/git/ref/heads/main":current,"/pulls/8":pr,
                    f"/git/commits/{TESTED}":commit,f"/compare/{BASE}...{MAIN}":comparison}[path]
        self.assertEqual(qa.prove_identity(event,TESTED,TREE,[MAIN,HEAD],get),8)
        with patch.dict(current,{"object":{"sha":BASE}}), self.assertRaises(ValueError):
            qa.prove_identity(event,TESTED,TREE,[MAIN,HEAD],get)
        with patch.dict(pr,{"merge_commit_sha":MAIN}), self.assertRaises(ValueError):
            qa.prove_identity(event,TESTED,TREE,[MAIN,HEAD],get)
        with patch.dict(pr,{"head":{"sha":HEAD,"repo":{"full_name":"fork/repo"}}}), self.assertRaises(ValueError):
            qa.prove_identity(event,TESTED,TREE,[MAIN,HEAD],get)
        with patch.dict(commit,{"tree":{"sha":BASE}}), self.assertRaises(ValueError):
            qa.prove_identity(event,TESTED,TREE,[MAIN,HEAD],get)
        with patch.dict(comparison,{"behind_by":1}), self.assertRaises(ValueError):
            qa.prove_identity(event,TESTED,TREE,[MAIN,HEAD],get)
        with patch.dict(event["head"],{"sha":BASE}), self.assertRaises(ValueError):
            qa.prove_identity(event,TESTED,TREE,[MAIN,HEAD],get)
        with patch.dict(event["base"],{"sha":MAIN}):
            self.assertEqual(qa.prove_identity(event,TESTED,TREE,[MAIN,HEAD],get),8)

    def test_exact_verified_proof(self):
        self.assertEqual(self.check(fixture()[0]), 77)

    def test_retained_job_identity_and_proof_artifact(self):
        for key, value in (("run_id", 999), ("head_sha", "f"*40), ("run_attempt", 3), ("id", 0)):
            get, _, _, jobs, _, _, _ = fixture()
            next(j for j in jobs if j["name"] == qa.BROWSER_JOB)[key] = value
            with self.assertRaises(ValueError):
                self.check(get)
        for key, value in (("digest", "sha256:" + "b"*64), ("size_in_bytes", 0),
                           ("expired", True), ("expires_at", NOW.isoformat()),
                           ("name", "client-roster-visual-review-77-2"),
                           ("workflow_run", {"id": 99, "head_sha": HEAD}),
                           ("size_in_bytes", qa.REPORT_CAP+1_000_001)):
            original = fixture()[0]
            def get(path, raw=False):
                data = original(path, raw=raw)
                if path == "/actions/runs/77/artifacts?per_page=100":
                    data["artifacts"][0][key] = value
                return data
            self.assertIsNone(self.check(get), key)
        for mode in ("missing", "ambiguous", "incomplete"):
            original = fixture()[0]
            def get(path, raw=False):
                data = original(path, raw=raw)
                if path == "/actions/runs/77/artifacts?per_page=100":
                    if mode == "missing":
                        return {"artifacts": [], "total_count": 0}
                    if mode == "ambiguous":
                        return {"artifacts": data["artifacts"] * 2, "total_count": 2}
                    return {**data, "total_count": 2}
                return data
            self.assertIsNone(self.check(get), mode)
        get, _, _, jobs, _, _, _ = fixture()
        next(j for j in jobs if j["name"] == qa.BROWSER_JOB)["steps"][-1]["conclusion"] = "skipped"
        self.assertIsNone(self.check(get))
        get, _, _, _, proof, _, _ = fixture()
        del proof["artifact"]
        self.assertIsNone(self.check(get))

    def test_wrong_tree_head_parent_attempt_and_pr(self):
        for key, value in [("tree", "f"*40), ("head", "f"*40), ("base", "f"*40), ("pr", 9), ("attempt", 1), ("run", 76)]:
            get, _, _, _, proof, _, _ = fixture()
            proof[key] = value
            with self.subTest(key=key):
                self.assertIsNone(self.check(get))

    def test_wrong_or_stale_runs(self):
        for key, value in [("event", "push"), ("status", "in_progress"),
                           ("conclusion", "failure"), ("head_sha", "f"*40),
                           ("head_repository", {"full_name": "fork/repo"}),
                           ("pull_requests", [{"number": 9}]),
                           ("updated_at", (NOW-dt.timedelta(days=8)).isoformat())]:
            get, _, run, _, _, _, _ = fixture()
            run[key] = value
            with self.subTest(key=key):
                self.assertIsNone(self.check(get))

    def test_missing_jobs_or_failed_build(self):
        for name in qa.FULL_JOBS | {qa.PROOF_JOB, "smart / selected (all)"}:
            get, _, _, full, _, _, _ = fixture()
            next(j for j in full if j["name"] == name)["conclusion"] = "skipped"
            with self.subTest(name=name):
                self.assertIsNone(self.check(get))
        get, _, _, _, _, _, builds = fixture()
        builds[0]["conclusion"] = "failure"
        self.assertIsNone(self.check(get))

    def test_latest_attempt_and_full_inventory_required(self):
        for workflow in ("validate.yml", "preflight-check.yml"):
            for conclusion, status in (("failure", "completed"), ("cancelled", "completed"),
                                       ("skipped", "completed"), (None, "in_progress")):
                original = fixture()[0]
                def get(path, raw=False):
                    data = original(path, raw=raw)
                    if path.startswith("/actions/workflows/" + workflow + "/runs?"):
                        self.assertNotIn("status=success", path)
                        old = data["workflow_runs"][0]
                        return {"workflow_runs": [old, {**old, "id": old["id"] + 1,
                                                        "conclusion": conclusion, "status": status}],
                                "total_count": 2}
                    return data
                with self.subTest(workflow=workflow, conclusion=conclusion):
                    self.assertIsNone(self.check(get))
            original = fixture()[0]
            def incomplete(path, raw=False):
                data = original(path, raw=raw)
                if path.startswith("/actions/workflows/" + workflow + "/runs?"):
                    return {**data, "total_count": 2}
                return data
            self.assertIsNone(self.check(incomplete))
        original = fixture()[0]
        def ambiguous(path, raw=False):
            data = original(path, raw=raw)
            if path.startswith("/actions/workflows/preflight-check.yml/runs?"):
                old = data["workflow_runs"][0]
                later_id = {**old, "id": old["id"] + 1,
                            "updated_at": (NOW-dt.timedelta(minutes=1)).isoformat()}
                return {"workflow_runs": [old, later_id], "total_count": 2}
            return data
        self.assertIsNone(self.check(ambiguous))

    def test_actual_pr_isolated_step_required(self):
        for missing in ("Fast preflight before path selection", "Select changed paths", "Run isolated checks"):
            for result in ("skipped", "failure", "missing"):
                get, _, _, jobs, _, _, _ = fixture()
                preflight = next(j for j in jobs if j["name"] == "ERP preflight")
                if result == "missing":
                    preflight["steps"] = [s for s in preflight["steps"] if s["name"] != missing]
                else:
                    next(s for s in preflight["steps"] if s["name"] == missing)["conclusion"] = result
                self.assertIsNone(self.check(get))
        get, _, _, jobs, _, _, _ = fixture()
        preflight = next(j for j in jobs if j["name"] == "ERP preflight")
        preflight["steps"].append(dict(preflight["steps"][-1]))
        self.assertIsNone(self.check(get))

    def test_wrong_git_tree_and_parents(self):
        for key, value in [("tree", {"sha": "f"*40}), ("parents", [{"sha": HEAD}, {"sha": BASE}])]:
            get, _, _, _, _, commit, _ = fixture()
            commit[key] = value
            self.assertIsNone(self.check(get))

    def test_direct_or_fork_merge_and_ambiguous_proof(self):
        for key, value in [("merge_commit_sha", "f"*40), ("merged_at", None),
                           ("head", {"sha": HEAD, "repo": {"full_name": "fork/repo"}})]:
            get, pr, _, _, _, _, _ = fixture()
            pr[key] = value
            self.assertIsNone(self.check(get))
        with self.assertRaises(ValueError):
            qa.proof_from_log("")
        with self.assertRaises(ValueError):
            qa.proof_from_log(qa.MARKER + "{}\n" + qa.MARKER + "{}")

    def test_sensitive_path_requires_full_gate(self):
        for path in ["migrations/001.sql", "app/foo.sql", "scripts/test-foo.mjs",
                     ".github/workflows/qa.yml", "package-lock.json", "wrangler.jsonc",
                     "app/routes/test/foo.ts", "app/foo.test.ts", "workers/schema.json", "workers/lib/schema.ts", "app/lib/migration.ts",
                     "workers/app.ts", "app/root.tsx", "app/routes.ts", "app/lib/auth.server.ts",
                     "workers/lib/rbac.ts", "app/routes/security.tsx", "app/lib/tenant-policy.ts",
                     "app/components/shared/Button.tsx", "app/lib/session.ts", "app/lib/permissions.ts"]:
            with patch.object(qa, "git", return_value=path + "\0"):
                self.assertFalse(qa.app_only(BASE, MAIN), path)
        with patch.object(qa, "git", side_effect=["app/routes/clients.tsx\0workers/lib/client.ts\0", "-old\n+new"]):
            self.assertTrue(qa.app_only(BASE, MAIN))

    def test_embedded_schema_change_requires_full_gate(self):
        for ddl in ["+CREATE TABLE IF NOT EXISTS a (id int)", "+ALTER TABLE a ADD COLUMN b TEXT",
                    "+DROP INDEX xyz", "+CREATE UNIQUE INDEX xy ON a(b)", "+CREATE\n+TABLE a (id int)",
                    "+PRAGMA table_info(a)", "+schema_version = 3"]:
            with patch.object(qa, "git", side_effect=["workers/lib/client.ts\0", ddl]):
                self.assertFalse(qa.app_only(BASE, MAIN), ddl)

    def test_embedded_security_change_requires_full_gate(self):
        for change in ("+requirePermission(actor)", "+authorization = false", "-if (tenantId !== owner)",
                       "+send(api_key)", "+password = ''", "+sessionToken = null", "+csrf = false",
                       "-where pop_id = ?", "+decrypt(blob)", "-checkAccessToken()"):
            with patch.object(qa, "git", side_effect=["app/routes/clients.tsx\0", change]):
                self.assertFalse(qa.app_only(BASE, MAIN), change)

    def test_main_gate_and_failure_fallback(self):
        env = {"GITHUB_REPOSITORY": qa.REPO, "GITHUB_EVENT_NAME": "push", "GITHUB_REF": "refs/heads/main", "QA_REUSE_ENABLED": "true"}
        with (patch.dict(os.environ, env, clear=True),
              patch.object(qa.sys, "argv", ["qa-tree-proof.py", "verify"]),
              patch.object(qa, "revision", return_value=(MAIN, TREE, [BASE, HEAD])),
              patch.object(qa, "app_only", return_value=True),
              patch.object(qa, "verify", return_value=77) as verify,
              patch.object(qa, "output_reuse") as out):
            qa.main()
            out.assert_called_with(True)
            for key, value in [("GITHUB_EVENT_NAME", "pull_request"), ("GITHUB_EVENT_NAME", "workflow_dispatch"),
                               ("GITHUB_EVENT_NAME", "merge_group"), ("GITHUB_REF", "refs/heads/feature"),
                               ("GITHUB_REPOSITORY", "fork/repo"), ("QA_REUSE_ENABLED", "false")]:
                with patch.dict(os.environ, {key: value}):
                    verify.reset_mock()
                    qa.main()
                    verify.assert_not_called()
                    out.assert_called_with(False)
            with patch.object(qa, "verify", side_effect=PermissionError("missing authenticated evidence")):
                qa.main()
                out.assert_called_with(False)
            with patch.object(qa, "app_only", return_value=False):
                qa.main()
                out.assert_called_with(False)

    def test_cache_headroom(self):
        self.assertTrue(cache.within_budget(0, 1))
        self.assertTrue(cache.within_budget(6_000_000_000, 600_000_000))
        self.assertFalse(cache.within_budget(6_400_000_000, 600_000_000))
        self.assertFalse(cache.within_budget(0, 600_000_001))
        self.assertFalse(cache.within_budget(-1, 0))

    def test_workflow_contracts(self):
        workflow = pathlib.Path(".github/workflows")
        preflight = (workflow / "preflight-check.yml").read_text()
        self.assertIn("heavy: ${{ needs.preflight.outputs.heavy == 'true' }}", preflight)
        self.assertIn("needs.preflight.outputs.reuse_full == 'true'", preflight)
        self.assertIn("name: Run isolated checks", preflight)
        self.assertIn("QA_REUSE_ENABLED: 'true'", preflight)
        self.assertIn("qa-tree-proof.py verify", preflight)
        smart = (workflow / "smart-test.yml").read_text()
        self.assertIn("needs: selected", smart)
        self.assertIn("github.event_name == 'push' && github.ref == 'refs/heads/main' && inputs.reuse_full", smart)
        fast = (workflow / "fast-erp-checks.yml").read_text()
        for name in ["client-roster-browser", "network-and-mobile", "dashboard-and-billing-regressions"]:
            job = fast.split("  " + name + ":\n", 1)[1].split("\n    runs-on:", 1)[0]
            self.assertIn("!(github.event_name == 'push' && github.ref == 'refs/heads/main' && inputs.reuse_full == true)", job)
        security = fast.split("  security-and-billing:\n", 1)[1].split("\n    runs-on:", 1)[0]
        self.assertNotIn("reuse_full", security)
        self.assertIn("inputs.smart_heavy == true", security)
        self.assertIn("qa-tree-proof.py prove", preflight)
        self.assertIn("needs: [preflight, smart]", preflight)
        self.assertIn("github.event.repository.private == false", preflight)
        self.assertNotIn("runs-on: [self-hosted", preflight)
        self.assertIn("QA_FAILED: ${{ job.status != 'success' }}", (workflow / "fast-erp-checks.yml").read_text())
        for f in ["deploy.yml", "github-ubuntu-deploy.yml", "payment-backup-ui-release.yml", "release-checkpoint.yml"]:
            text = (workflow / f).read_text()
            self.assertIn("isp-erp-production", text)
            if f != "deploy.yml":
                self.assertIn("cancel-in-progress: false", text)
        for f in ["validate.yml", "fast-erp-checks.yml"]:
            text = (workflow / f).read_text()
            self.assertIn("github.event_name == 'pull_request'", text)
            self.assertIn("'docs/**/AI_RULES.md'", text)
            self.assertNotIn("'docs/**'\n", text)
        checkpoint = (workflow / "release-checkpoint.yml").read_text()
        self.assertIn("workflow_dispatch:", checkpoint)
        self.assertIn("github.repository != 'josimbd/isp-erp1'", checkpoint)
        self.assertNotIn("schedule:", checkpoint)
        self.assertNotIn("wrangler deploy", checkpoint)
        self.assertNotIn("d1 migrations", checkpoint)

    def test_actual_workflow_core_shell_isolated_and_failure_blocks(self):
        preflight = pathlib.Path(".github/workflows/preflight-check.yml").read_text()
        main_proof = preflight.index("name: Verify exact successful PR QA tree for Main reuse")
        self.assertLess(preflight.index("name: Fast preflight before path selection"), main_proof)
        self.assertLess(preflight.index("name: Select changed paths"), main_proof)
        self.assertLess(main_proof, preflight.index("name: Run isolated checks"))
        self.assertLess(main_proof, preflight.index("name: Provision isolated schema interpreter"))
        full = preflight.split("name: Run isolated checks", 1)[1].split("name: Recheck exact Main core TypeScript", 1)[0]
        self.assertIn("steps.qa_reuse.outputs.reuse != 'true'", full)
        self.assertIn("node scripts/preflight.js", full)
        core = preflight.split("name: Recheck exact Main core TypeScript after verified PR matrix", 1)[1].split("\n  smart:", 1)[0]
        self.assertIn("github.event_name == 'push' && github.ref == 'refs/heads/main'", core)
        self.assertIn("steps.qa_reuse.outputs.reuse == 'true'", core)
        script = textwrap.dedent(core.split("run: |\n", 1)[1]).strip()
        subprocess.run(["bash", "-n", "-c", script], check=True)
        with tempfile.TemporaryDirectory() as work:
            root = pathlib.Path(work).resolve()
            checkout = root / "checkout"
            checkout.mkdir()
            scratch = root / "runner"
            scratch.mkdir()
            bin_dir = root / "bin"
            bin_dir.mkdir()
            env = {**os.environ, "PATH": str(bin_dir) + ":" + os.environ["PATH"]}
            def git(*args):
                return subprocess.check_output(["git", "-C", str(checkout), *args], env=env, text=True).strip()
            git("init", "-q")
            git("config", "user.email", "ci@example.invalid")
            git("config", "user.name", "CI fixture")
            (checkout / ".gitignore").write_text("node_modules/\n")
            (checkout / "worker-configuration.d.ts").write_text("original\n")
            (checkout / "node_modules").mkdir()
            git("add", ".")
            git("commit", "-qm", "fixture")
            head = git("rev-parse", "HEAD")
            env.update({"GITHUB_SHA": head, "GITHUB_WORKSPACE": str(checkout),
                        "RUNNER_TEMP": str(scratch), "GH_TOKEN": "not-for-typecheck"})
            npm = bin_dir / "npm"
            npm.write_text('#!/bin/sh\nset -eu\n'
                           'test "$*" = "run typecheck"\n'
                           'test -L node_modules && test ! -d .git\n'
                           'test -z "${GH_TOKEN:-}" && test "$CI" = true\n'
                           f'test "$VITE_JUPITERBD_RELEASE_SHA" = "{head}"\n'
                           'printf "regenerated\\n" > worker-configuration.d.ts\n')
            npm.chmod(0o700)
            success = subprocess.run(["bash", "-c", script], cwd=checkout, env=env, capture_output=True)
            self.assertEqual(success.returncode, 0, success.stderr.decode())
            self.assertEqual((checkout / "worker-configuration.d.ts").read_text(), "original\n")
            self.assertFalse(list(scratch.iterdir()))
            npm.write_text("#!/bin/sh\nexit 9\n")
            fail = subprocess.run(["bash", "-c", script], cwd=checkout, env=env, capture_output=True)
            self.assertEqual(fail.returncode, 9)
            self.assertFalse(list(scratch.iterdir()))

    def test_checkpoint_stable_tag_validation(self):
        self.assertTrue(release.tag_pattern("stable-before-20261229T120000Z-aaaaaaaaaaaa-bbbbbbbbbbbb"))
        for bad in ["latest", "stable-before-20261229-aaaa", "../main", "refs/tags/stable"]:
            self.assertFalse(release.tag_pattern(bad))
        with patch.object(release.subprocess, "run"), patch.object(release, "live_sha", return_value=BASE):
            release.verify_stable(BASE, MAIN, "https://example.test/login")
            with self.assertRaises(ValueError):
                release.verify_stable(HEAD, MAIN, "https://example.test/login")
            with self.assertRaises(ValueError):
                release.verify_stable(MAIN, MAIN, "https://example.test/login")


if __name__ == "__main__":
    unittest.main()
