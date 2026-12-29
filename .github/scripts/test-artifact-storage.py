import datetime as dt
import hashlib
import io
import urllib.error
import zipfile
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
                manifest = pathlib.Path(storage.EVIDENCE_MANIFEST)
                manifest.write_text("".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.as_posix()}\n" for p in sorted(folder.iterdir())))
                manifest_size = manifest.stat().st_size
                path, size, full = storage.prepare_visual(True, False)
                self.assertFalse(full)
                self.assertEqual(size, manifest_size)
                self.assertEqual(sorted(x.name for x in pathlib.Path(path).iterdir()), ["sha256.txt"])
                path, size, full = storage.prepare_visual(True, True)
                self.assertEqual(size, manifest_size + 100)
                self.assertEqual(len(list(pathlib.Path(path).glob("*.png"))), 1)
                path, size, full = storage.prepare_visual(False, True)
                self.assertTrue(full)
                self.assertEqual(path, storage.COMPLETE_ARCHIVE)
                archive = pathlib.Path(path)
                self.assertEqual(size, archive.stat().st_size)
                with zipfile.ZipFile(archive) as z:
                    self.assertEqual(set(z.namelist()), {storage.EVIDENCE_MANIFEST, str(folder / "a.png"), str(folder / "b.log")})
                    self.assertEqual(z.read(str(folder / "a.png")), b"x" * 100)
                    self.assertEqual(z.read(storage.EVIDENCE_MANIFEST), manifest.read_bytes())
                original = archive.read_bytes()
                storage.prepare_visual(False, False)
                self.assertEqual(archive.read_bytes(), original)
                run, attempt = 12, 3
                name = f"client-roster-visual-review-{run}-{attempt}"
                accepted = {"id": 7, "name": name, "size_in_bytes": size, "expired": False}
                with patch.dict(os.environ, {"GITHUB_REPOSITORY": storage.TARGET, "GITHUB_RUN_ID": str(run), "GITHUB_RUN_ATTEMPT": str(attempt)}):
                    with patch.object(storage, "api", return_value={"total_count": 1, "artifacts": [accepted]}), patch.object(storage, "download_verified") as readback:
                        self.assertTrue(storage.reconcile_visual(name))
                        readback.assert_called_once_with(7, archive)
                    with patch.object(storage, "api", return_value={"total_count": 0, "artifacts": []}):
                        self.assertFalse(storage.reconcile_visual(name))
                    with patch.object(storage, "api", return_value={"total_count": 2, "artifacts": [accepted, accepted]}), self.assertRaises(ValueError):
                        storage.reconcile_visual(name)
                (folder / "a.png").write_bytes(b"tampered")
                for cache in (True, False):
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(cache, False)
                (folder / "a.png").write_bytes(b"x" * 100)
                manifest.write_text(manifest.read_text() + manifest.read_text())
                with self.assertRaises(ValueError):
                    storage.prepare_visual(False, False)
            finally:
                os.chdir(old)

    def test_bounded_transient_retry(self):
        def error(status):
            return urllib.error.HTTPError("https://example.invalid", status, "fixture", {}, None)
        pauses = []
        with patch.object(storage, "report"):
            from unittest.mock import Mock
            operation = Mock(side_effect=[error(503), error(429), "accepted"])
            self.assertEqual(storage.retry_read(operation, "fixture", pauses.append), "accepted")
            self.assertEqual(pauses, [1, 2])
            operation = Mock(side_effect=error(403))
            with self.assertRaises(urllib.error.HTTPError):
                storage.retry_read(operation, "fixture", pauses.append)
            self.assertEqual(operation.call_count, 1)
            operation = Mock(side_effect=TimeoutError())
            with self.assertRaises(TimeoutError):
                storage.retry_read(operation, "fixture", lambda _: None)
            self.assertEqual(operation.call_count, 3)

    def test_readback_exact_hash(self):
        with tempfile.TemporaryDirectory() as root:
            archive = pathlib.Path(root) / "client-roster-complete.zip"
            archive.write_bytes(b"complete")
            def outer(data):
                stream = io.BytesIO()
                with zipfile.ZipFile(stream, "w") as z:
                    z.writestr(archive.name, data)
                stream.seek(0)
                return stream
            with patch.dict(os.environ, {"GH_TOKEN": "synthetic-token"}):
                with patch.object(storage.urllib.request, "build_opener") as opener:
                    opener.return_value.open.return_value = outer(b"complete")
                    storage.download_verified(7, archive)
                    opener.return_value.open.return_value = outer(b"tampered")
                    with self.assertRaises(ValueError):
                        storage.download_verified(7, archive)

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
