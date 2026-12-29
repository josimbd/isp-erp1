"""Local Git and mocked provider tests; no external requests or credentials."""
import importlib.util
import json
import subprocess
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch, MagicMock

spec = importlib.util.spec_from_file_location("mirror", Path(__file__).with_name("live-release-mirror.py"))
mirror = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mirror)


def source_config(repo, repo_id, *, enabled=False, previews=False):
    owner, name = repo.split("/")
    return {"git_repository": {"repo_id": str(repo_id), "repo_name": name,
                               "provider_type": "github", "provider_account_name": owner,
                               "branch": "main"},
            "auto_build_enabled": enabled, "previews_enabled": previews,
            "production_settings": {"deploy_command": "npx wrangler versions upload"}}


def fake_cf(legacy_enabled=False, pages_enabled=False, unknown_build=False):
    primary = {"id": mirror.PRIMARY_WORKER, "tag": mirror.PRIMARY_TAG}
    commercial = {"id": "commercial-fixture", "tag": "a" * 32}
    def call(path, **kwargs):
        if path.endswith("/workers/scripts"):
            return ([primary] if mirror.PRIMARY in path else [commercial]), {}
        if path.endswith("/builds/workers/" + mirror.PRIMARY_TAG):
            return source_config(mirror.SOURCE, mirror.SOURCE_ID), {}
        if path.endswith("/builds/workers/" + commercial["tag"]):
            if unknown_build:
                raise mirror.Blocked("unverified build")
            return source_config(mirror.TARGET, mirror.TARGET_ID, enabled=legacy_enabled), {}
        if "/pages/projects?" in path:
            rows = [{"source": {"type": "github", "config": {
                "owner": "jupiteronlinebd-oss", "repo_name": "isp-erp",
                "deployments_enabled": pages_enabled,
                "production_deployments_enabled": pages_enabled,
                "preview_deployment_setting": "none"}}}] if mirror.COMMERCIAL in path else []
            return rows, {"page": 1, "total_pages": 1}
        raise AssertionError(path)
    return call


def run_git(directory, *args):
    return subprocess.check_output(["git", "-C", str(directory), *args], text=True,
                                   stderr=subprocess.DEVNULL).strip()


class MirrorTests(unittest.TestCase):
    def test_entrypoint_pending_dry_and_apply(self):
        source, destination, candidate = "a" * 40, "b" * 40, "c" * 40
        env = {"GITHUB_REPOSITORY": mirror.SOURCE, "GITHUB_REPOSITORY_ID": str(mirror.SOURCE_ID),
               "GITHUB_REF": "refs/heads/main", "GITHUB_REF_PROTECTED": "true",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_SHA": source,
               "ERP_LIVE_MIRROR_ENABLED": "true", "ERP_MIRROR_SOURCE_PUBLIC": "true",
               "ERP_MIRROR_TARGET_TOKEN": "synthetic-target",
               "ERP_MIRROR_CF_READ_TOKEN": "synthetic-cf"}
        for apply, live, expect_push in ((True, destination, False), (False, source, False),
                                        (True, source, True)):
            instance = MagicMock()
            instance.rev.side_effect = [source, destination]
            with patch.dict(mirror.os.environ, env, clear=True), patch.object(mirror, "Git", return_value=instance), \
                    patch.object(mirror, "current_head", side_effect=[source, destination, source, destination, candidate]), \
                    patch.object(mirror, "mirror_commit", return_value=candidate), \
                    patch.object(mirror, "live_release", return_value=("deployment", "version", live)), \
                    patch.object(mirror, "verify_target_interlocks"), patch.object(mirror, "verify_build_interlocks"):
                mirror.run(apply)
            pushes = [call for call in instance.call.call_args_list if call.args[0] == "push"]
            self.assertEqual(len(pushes), int(expect_push))
            if expect_push:
                self.assertEqual(pushes[0].args[1:], ("https://github.com/" + mirror.TARGET + ".git",
                                                    candidate + ":refs/heads/main"))

    def test_repository_interlocks(self):
        def fake(enabled=False, hooks=None, ident=mirror.TARGET_ID):
            def gh(path):
                if path.endswith("/actions/permissions"):
                    return {"enabled": enabled}
                if "/hooks?" in path:
                    return hooks or []
                return {"id": ident, "full_name": mirror.TARGET, "default_branch": "main"}
            return gh
        mirror.verify_target_interlocks(fake())
        for provider in (fake(True), fake(hooks=[{"active": True, "events": ["push"]}]), fake(ident=9)):
            with self.assertRaises(mirror.Blocked):
                mirror.verify_target_interlocks(provider)

    def test_no_old_worker_or_pages_automatic_deploy(self):
        mirror.verify_build_interlocks(fake_cf())
        for client in (fake_cf(legacy_enabled=True), fake_cf(pages_enabled=True),
                       fake_cf(unknown_build=True)):
            with self.assertRaises(mirror.Blocked):
                mirror.verify_build_interlocks(client)

    def test_unknown_worker_build_is_not_absence(self):
        expected = {"success": False, "errors": [{"code": 12040}], "result": None}
        with patch.object(mirror, "request", return_value=(404, {}, json.dumps(expected).encode())):
            self.assertEqual(mirror.cloudflare("/fixture", "fixture", no_build=True), (None, {}))
        with patch.object(mirror, "request", return_value=(404, {}, b'{"errors":[{"code":8000008}]}')):
            with self.assertRaises(mirror.Blocked):
                mirror.cloudflare("/fixture", "fixture", no_build=True)

    def test_live_requires_single_deployment_and_exact_authoritative_route_header(self):
        sha = "b" * 40
        version_id = "12345678-1234-1234-1234-123456789abc"
        deploy_id = "abcdefab-abcd-abcd-abcd-abcdefabcdef"
        def cf(path, **_):
            if "/deployments?" in path:
                return {"deployments": [{"id": deploy_id,
                    "versions": [{"version_id": version_id, "percentage": 100}]}]}, {}
            return {"id": version_id, "annotations": {"workers/tag": sha}}, {}
        headers = Message()
        headers.add_header("X-Jupiter-Release-SHA", sha)
        with patch.object(mirror, "request", return_value=(401, headers, b"{}")):
            self.assertEqual(mirror.live_release(cf), (deploy_id, version_id, sha))
        for status in (200, 302, 403):
            with patch.object(mirror, "request", return_value=(status, headers, b"{}")):
                with self.assertRaises(mirror.Blocked):
                    mirror.live_release(cf)
        headers.add_header("X-Jupiter-Release-SHA", "c" * 40)
        with patch.object(mirror, "request", return_value=(401, headers, b"{}")):
            with self.assertRaises(mirror.Blocked):
                mirror.live_release(cf)
        with self.assertRaises(mirror.Blocked):
            mirror.live_release(lambda *a, **k: ({"deployments": [{"id": deploy_id,
                "versions": [{"version_id": version_id, "percentage": 90}]}]}, {}))

    def test_real_git_tree_fast_forward_replay_and_divergence(self):
        with tempfile.TemporaryDirectory(prefix="mirror-fixture-") as tmp:
            directory = Path(tmp)
            run_git(directory, "init", "-q")
            run_git(directory, "config", "user.name", "Fixture")
            run_git(directory, "config", "user.email", "qa@example.invalid")
            (directory / "data.txt").write_text("shared baseline\n")
            run_git(directory, "add", "data.txt")
            run_git(directory, "commit", "-qm", "source baseline")
            source = run_git(directory, "rev-parse", "HEAD")
            tree = run_git(directory, "rev-parse", "HEAD^{tree}")
            # Distinct target history with exact reviewed baseline tree.
            target = subprocess.check_output(["git", "-C", tmp, "commit-tree", tree],
                                             input="old baseline\n", text=True).strip()
            (directory / "data.txt").write_text("qualified release\n")
            run_git(directory, "commit", "-qam", "candidate release")
            candidate = run_git(directory, "rev-parse", "HEAD")
            git = mirror.Git(directory)
            with (patch.object(mirror, "BASE_SOURCE", source),
                  patch.object(mirror, "BASE_TARGET", target),
                  patch.object(mirror, "BASE_TREE", tree)):
                self.assertIsNone(mirror.mirror_commit(git, target, source))
                commit = mirror.mirror_commit(git, target, candidate)
                self.assertTrue(git.ancestor(target, commit))
                self.assertEqual(git.rev(commit + "^{tree}"), git.rev(candidate + "^{tree}"))
                self.assertIsNone(mirror.mirror_commit(git, commit, candidate))
                # Actual fast-forward push to an isolated bare destination.
                dest = directory / "destination"
                dest.mkdir()
                run_git(dest, "init", "--bare", "-q")
                run_git(directory, "push", str(dest), target + ":refs/heads/main")
                run_git(directory, "push", str(dest), commit + ":refs/heads/main")
                self.assertEqual(run_git(dest, "rev-parse", "refs/heads/main"), commit)
                # Ordinary divergent manual edit cannot overwrite old Main.
                divergent = subprocess.check_output(
                    ["git", "-C", tmp, "commit-tree", tree, "-p", commit],
                    input="manual target edit\n", text=True).strip()
                with self.assertRaises(mirror.Blocked):
                    mirror.mirror_commit(git, divergent, candidate)
                (directory / "data.txt").write_text("next qualified release\n")
                run_git(directory, "commit", "-qam", "next release")
                second = run_git(directory, "rev-parse", "HEAD")
                following = mirror.mirror_commit(git, commit, second)
                self.assertTrue(git.ancestor(commit, following))
                self.assertEqual(git.rev(following + "^{tree}"), git.rev(second + "^{tree}"))
                with self.assertRaises(mirror.Blocked):
                    mirror.mirror_commit(git, following, candidate)

    def test_old_account_or_unprotected_source_cannot_execute(self):
        import os
        sample = {"GITHUB_REPOSITORY": mirror.TARGET, "GITHUB_REPOSITORY_ID": str(mirror.TARGET_ID),
                  "GITHUB_REF": "refs/heads/main", "GITHUB_REF_PROTECTED": "true",
                  "GITHUB_EVENT_NAME": "schedule", "ERP_LIVE_MIRROR_ENABLED": "true",
                  "ERP_MIRROR_SOURCE_PUBLIC": "true"}
        with patch.dict(os.environ, sample, clear=True):
            with self.assertRaises(mirror.Blocked):
                mirror.run(True)
        sample.update({"GITHUB_REPOSITORY": mirror.SOURCE, "GITHUB_REPOSITORY_ID": str(mirror.SOURCE_ID),
                       "GITHUB_REF_PROTECTED": "false"})
        with patch.dict(os.environ, sample, clear=True):
            with self.assertRaises(mirror.Blocked):
                mirror.run(True)

        sample.update({"GITHUB_REF_PROTECTED": "true", "ERP_MIRROR_SOURCE_PUBLIC": "false",
                       "ERP_MIRROR_TARGET_TOKEN": "synthetic-target", "ERP_MIRROR_CF_READ_TOKEN": "synthetic-cf"})
        with patch.dict(os.environ, sample, clear=True), patch.object(mirror, "Git") as git:
            with self.assertRaises(mirror.Blocked):
                mirror.run(True)
            git.assert_not_called()

    def test_unknown_legacy_secret_is_not_accepted(self):
        env = {"GITHUB_REPOSITORY": mirror.SOURCE, "GITHUB_REPOSITORY_ID": str(mirror.SOURCE_ID),
               "GITHUB_REF": "refs/heads/main", "GITHUB_REF_PROTECTED": "true",
               "GITHUB_EVENT_NAME": "schedule", "ERP_LIVE_MIRROR_ENABLED": "true",
               "ERP_MIRROR_SOURCE_PUBLIC": "true", "TARGET_REPO_TOKEN": "old-unknown-scope",
               "ERP_MIRROR_CF_READ_TOKEN": "synthetic-cf"}
        with patch.dict(mirror.os.environ, env, clear=True), patch.object(mirror, "Git") as git:
            with self.assertRaises(mirror.Blocked):
                mirror.run(True)
            git.assert_not_called()

    def test_workflow_default_off_and_no_production_credentials(self):
        workflow = (Path(__file__).resolve().parent.parent / ".github/workflows/live-release-mirror.yml").read_text()
        self.assertIn("vars.ERP_LIVE_MIRROR_ENABLED == 'true'", workflow)
        self.assertIn("github.ref_protected", workflow)
        self.assertIn("github.repository == 'josimbd/isp-erp1'", workflow)
        self.assertIn("cancel-in-progress: false", workflow)
        self.assertIn("runs-on: ubuntu-latest", workflow)
        self.assertIn("github.event.repository.visibility == 'public'", workflow)
        self.assertIn("github.repository_id == '1507480534'", workflow)
        self.assertIn("environment: erp-live-mirror", workflow)
        self.assertNotIn("oracle-dnsb-log", workflow)
        self.assertNotIn("self-hosted", workflow)
        self.assertNotIn("TARGET_REPO_TOKEN", workflow)
        self.assertIn("python3 -I scripts/test-live-release-mirror.py", workflow)
        self.assertNotIn("CLOUDFLARE_API_TOKEN", workflow)
        self.assertNotIn("wrangler deploy", workflow)
        self.assertNotIn("pull_request:", workflow)


if __name__ == "__main__":
    unittest.main(verbosity=2)
