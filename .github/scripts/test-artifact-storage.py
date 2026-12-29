import datetime as dt
import importlib.util
import os
import pathlib
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "storage", pathlib.Path(__file__).with_name("artifact-storage.py"))
storage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage)
NOW = dt.datetime(2026, 12, 29, tzinfo=dt.timezone.utc)


def artifact(i, mb, age, name="client-roster-visual-review"):
    return {"id": i, "name": name, "size_in_bytes": mb * 1_000_000,
            "created_at": (NOW - dt.timedelta(days=age)).isoformat()}


class StorageTest(unittest.TestCase):
    def test_expiry_and_oldest_pressure(self):
        rows = [artifact(1, 120, 31), artifact(2, 100, 10),
                artifact(3, 150, 9), artifact(4, 200, 1)]
        candidates, remaining = storage.cleanup_plan(rows, NOW)
        self.assertEqual([x["id"] for x in candidates], [1, 2])
        self.assertEqual(remaining, 350_000_000)

    def test_protected_never_deleted_even_over_cap(self):
        rows = [artifact(1, 500, 90, "signed-APK"), artifact(2, 1, 90),
                artifact(3, 20, 90, "recovery-backup"), artifact(4, 12, 100, "unknown")]
        candidates, remaining = storage.cleanup_plan(rows, NOW)
        self.assertEqual([x["id"] for x in candidates], [2])
        self.assertEqual(remaining, 532_000_000)

    def test_boundary_and_empty(self):
        self.assertEqual(storage.cleanup_plan([], NOW), ([], 0))
        rows = [artifact(1, 200, 2, "client-roster-visual-review-123-1"), artifact(2, 200, 1)]
        self.assertEqual([x["id"] for x in storage.cleanup_plan(rows, NOW)[0]], [1])
        self.assertFalse(storage.admitted(379_000_000, 0))
        self.assertTrue(storage.admitted(370_000_000, 5_000_000))
        self.assertFalse(storage.admitted(390_000_000, 1))
        self.assertFalse(storage.admitted(0, -1))

    def test_paginated_and_inconsistent_inventories(self):
        first = [artifact(i, 1, 1) for i in range(100)]
        second = [artifact(100, 1, 1)]
        def get(method, path):
            return {"total_count": 101, "artifacts": first if path.endswith("page=1") else second}
        self.assertEqual(len(storage.list_artifacts(get)), 101)
        with self.assertRaises(ValueError):
            storage.list_artifacts(lambda m, p: {"total_count": 2, "artifacts": [artifact(1, 1, 1)]})

    def test_compact_report_and_full_fallback(self):
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as root:
            try:
                os.chdir(root)
                folder = pathlib.Path("artifacts/client-roster")
                folder.mkdir(parents=True)
                (folder / "a.png").write_bytes(b"x" * 100)
                (folder / "b.log").write_text("not needed")
                pathlib.Path("artifacts/client-roster-sha256.txt").write_text("manifest")
                path, size, full = storage.prepare_visual(True, False)
                self.assertFalse(full)
                self.assertEqual(size, 8)
                self.assertEqual(sorted(x.name for x in pathlib.Path(path).iterdir()), ["sha256.txt"])
                path, size, full = storage.prepare_visual(True, True)
                self.assertEqual(size, 108)
                self.assertEqual(len(list(pathlib.Path(path).glob("*.png"))), 1)
                path, size, full = storage.prepare_visual(False, True)
                self.assertTrue(full)
                self.assertIn("client-roster/", path)
                self.assertGreater(size, 108)
            finally:
                os.chdir(old)

    def test_real_cleanup_rechecks_and_preserves_protected(self):
        rows = [artifact(1, 100, 31), artifact(2, 200, 2),
                artifact(3, 250, 1, "jupiterbd-android-release-sha")]
        with patch.dict(os.environ, {"GITHUB_REPOSITORY": storage.TARGET,
                                     "GITHUB_REF": "refs/heads/main"}):
            with patch.object(storage.dt, "datetime", wraps=dt.datetime) as clock:
                clock.now.return_value = NOW
                with patch.object(storage, "list_artifacts", side_effect=[rows, [rows[2]]]), patch.object(storage, "api") as api:
                    self.assertEqual(storage.main(["cleanup"]), 0)
                    self.assertEqual(api.call_args_list, [(("DELETE", "/actions/artifacts/1"),),
                                                         (("DELETE", "/actions/artifacts/2"),)])

    def test_dry_run_and_repo_guard(self):
        with patch.dict(os.environ, {"GITHUB_REPOSITORY": storage.TARGET,
                                     "GITHUB_REF": "refs/heads/main"}):
            with patch.object(storage, "list_artifacts", return_value=[artifact(1, 10, 31)]), patch.object(storage, "api") as api:
                self.assertEqual(storage.main(["cleanup", "--dry-run"]), 0)
                api.assert_not_called()
        with patch.dict(os.environ, {"GITHUB_REPOSITORY": "other/repo",
                                     "GITHUB_REF": "refs/heads/main"}):
            with patch.object(storage, "api") as api, self.assertRaises(RuntimeError):
                storage.main(["cleanup"])
            api.assert_not_called()


if __name__ == "__main__":
    unittest.main()
