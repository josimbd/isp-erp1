import datetime as dt
import hashlib
import io
import json
import urllib.error
import zipfile
import importlib.util
import os
import pathlib
import re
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
                artifact(3, 150, 9), artifact(4, 300, 1)]
        candidates, remaining = storage.cleanup_plan(rows, NOW)
        self.assertEqual([x["id"] for x in candidates], [1, 2])
        self.assertEqual(remaining, 450_000_000)

    def test_protected_never_deleted_even_over_cap(self):
        rows = [artifact(1, 500, 90, "signed-APK"), artifact(2, 1, 90),
                artifact(3, 20, 90, "recovery-backup"), artifact(4, 12, 100, "unknown")]
        candidates, remaining = storage.cleanup_plan(rows, NOW)
        self.assertEqual([x["id"] for x in candidates], [2])
        self.assertEqual(remaining, 532_000_000)

    def test_boundary_and_empty(self):
        self.assertEqual(storage.cleanup_plan([], NOW), ([], 0))
        rows = [artifact(1, 250, 2, "client-roster-visual-review-123-1"), artifact(2, 250, 1)]
        self.assertEqual([x["id"] for x in storage.cleanup_plan(rows, NOW)[0]], [1])
        self.assertTrue(storage.admitted(478_360_164, 5_000_000))
        self.assertFalse(storage.admitted(494_000_000, 0))
        self.assertTrue(storage.admitted(470_000_000, 5_000_000))
        self.assertTrue(storage.admitted(490_000_000, 1))
        self.assertFalse(storage.admitted(489_000_000, 5_000_000))
        self.assertFalse(storage.admitted(0, -1))

    def test_cleanup_frees_room_whenever_an_upload_would_be_refused(self):
        # Pressure near the new admission limit must leave room for evidence.
        rows = [artifact(1, 126, 2), artifact(2, 114, 1), artifact(3, 252, 0)]
        self.assertFalse(storage.admitted(storage.size(rows), storage.REPORT_CAP))
        candidates, remaining = storage.cleanup_plan(rows, NOW)
        self.assertEqual([x["id"] for x in candidates], [1])
        self.assertTrue(storage.admitted(remaining, storage.REPORT_CAP))
        self.assertTrue(storage.admitted(storage.CLEANUP_TARGET, storage.REPORT_CAP))

    def test_visual_evidence_is_kept_for_one_day(self):
        workflows = pathlib.Path(__file__).resolve().parent.parent / "workflows"
        fast = (workflows / "fast-erp-checks.yml").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r"retention-days: (\d+)", fast), ["1"])

    def test_active_primary_visual_artifact_admission_serialized(self):
        workflows = pathlib.Path(__file__).resolve().parent.parent / "workflows"
        producers = {p.name for p in workflows.glob("*.yml")
                     if "actions/upload-artifact@" in p.read_text(encoding="utf-8")}
        self.assertEqual(producers, {"fast-erp-checks.yml", "build-mobile-apk.yml"})
        fast = (workflows / "fast-erp-checks.yml").read_text(encoding="utf-8")
        browser = fast.split("  client-roster-browser:\n",1)[1]
        self.assertIn("    concurrency:\n      group: erp-primary-visual-artifact\n      cancel-in-progress: false", browser)
        self.assertEqual(browser.count("actions/upload-artifact@"),1)
        apk = (workflows / "build-mobile-apk.yml").read_text(encoding="utf-8")
        self.assertIn("if: github.repository != 'josimbd/isp-erp1'", apk)
        self.assertEqual(storage.CAP,500_000_000)
        self.assertEqual(storage.ADMISSION_CAP,495_000_000)
        self.assertEqual(storage.CLEANUP_TARGET,450_000_000)
        self.assertEqual(storage.REPORT_CAP,5_000_000)

    def test_paginated_and_inconsistent_inventories(self):
        first = [artifact(i, 1, 1) for i in range(100)]
        second = [artifact(100, 1, 1)]
        def get(method, path):
            return {"total_count": 101, "artifacts": first if path.endswith("page=1") else second}
        self.assertEqual(len(storage.list_artifacts(get)), 101)
        with self.assertRaises(ValueError):
            storage.list_artifacts(lambda m, p: {"total_count": 2, "artifacts": [artifact(1, 1, 1)]})

    def test_complete_failure_archive(self):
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
                path, size, full = storage.prepare_visual(True)
                self.assertTrue(full)
                self.assertEqual(path, storage.COMPLETE_ARCHIVE)
                archive = pathlib.Path(path)
                self.assertEqual(size, archive.stat().st_size)
                with zipfile.ZipFile(archive) as z:
                    self.assertEqual(set(z.namelist()), {storage.EVIDENCE_MANIFEST, str(folder / "a.png"), str(folder / "b.log")})
                    self.assertEqual(z.read(str(folder / "a.png")), b"x" * 100)
                    self.assertEqual(z.read(storage.EVIDENCE_MANIFEST), manifest.read_bytes())
                original = archive.read_bytes()
                storage.prepare_visual(True)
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
                with self.assertRaises(ValueError):
                    storage.prepare_visual(True)
                (folder / "a.png").write_bytes(b"x" * 100)
                manifest.write_text(manifest.read_text() + manifest.read_text())
                with self.assertRaises(ValueError):
                    storage.prepare_visual(True)
            finally:
                os.chdir(old)

    def test_compact_success_keeps_all_hashes_and_required_originals(self):
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as root:
            try:
                os.chdir(root)
                source = pathlib.Path(storage.EVIDENCE_DIR)
                source.mkdir(parents=True)
                captures = []
                for name in ("customers", "billing", "monitoring"):
                    for width in (1536, 1440, 390, 360):
                        for theme in ("light", "dark"):
                            captures.append({"name": name, "width": width, "theme": theme})
                            (source / f"{name}-{width}-{theme}.png").write_bytes((name+str(width)+theme).encode()*1000)
                (source / "metrics.json").write_text(json.dumps({"captures": captures, "failures": []}))
                backup_captures = []
                for name, width, theme, language in sorted(storage.BACKUP_REVIEW_VARIANTS):
                    shot = f"backup-review-{name}.png"
                    (source / shot).write_bytes((name+str(width)+theme).encode()*1000)
                    backup_captures.append({"name":name, "width":width, "theme":theme, "language":language,
                                            "screenshot":shot, "status":"pass", "ownerOnly":True,
                                            "holdDenied":True, "previewNoApi":True})
                backup_metrics = pathlib.Path(storage.BACKUP_REVIEW_METRICS)
                backup_metrics.write_text(json.dumps({"captures":backup_captures, "failures":[]}))
                nav_captures = []
                for name,width,theme in sorted(storage.NAV_REVIEW_VARIANTS):
                    shot=f"navigation-review-{name}.png"
                    (source / shot).write_bytes((name+str(width)+theme).encode()*100)
                    nav_captures.append({"name":name,"width":width,"theme":theme,"screenshot":shot,"status":"pass",
                                         "codeOnly":True,"freshClick":True,"deduplicated":True,"hiddenDenied":True})
                nav_metrics=pathlib.Path(storage.NAV_REVIEW_METRICS)
                nav_metrics.write_text(json.dumps({"captures":nav_captures,"failures":[],"saveDataDenied":True}))
                wizard_captures = []
                for width,theme,language in sorted(storage.QUICK_SETUP_VARIANTS):
                    shot=f"quick-setup-{width}-{theme}.png"
                    (source / shot).write_bytes((str(width)+theme).encode()*100)
                    wizard_captures.append({"width":width,"theme":theme,"language":language,"screenshot":shot,"status":"pass",
                                            "routerProtected":True,"packageCreated":True,"optionalSkipped":True})
                wizard_metrics=pathlib.Path(storage.QUICK_SETUP_METRICS)
                wizard_metrics.write_text(json.dumps({"captures":wizard_captures,"failures":[]}))
                for prefix, checks in storage.MODULE_REVIEW_EVIDENCE:
                    captures = []
                    for name, width, theme, language in sorted(storage.BACKUP_REVIEW_VARIANTS):
                        shot = f"{prefix}-{name}.png"
                        (source / shot).write_bytes((prefix+name+str(width)+theme).encode()*1000)
                        captures.append({"name":name, "width":width, "theme":theme, "language":language,
                                         "screenshot":shot, "status":"pass", "externalCalls":0,
                                         **dict.fromkeys(checks, True)})
                    (source / f"{prefix}-metrics.json").write_text(json.dumps({"captures":captures, "failures":[]}))
                (source / "other.bin").write_bytes(b"synthetic" * 30000)
                manifest = pathlib.Path(storage.EVIDENCE_MANIFEST)
                def update_manifest():
                    manifest.write_text("".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.as_posix()}\n" for p in sorted(source.iterdir())))
                update_manifest()
                env = {"GITHUB_REPOSITORY": storage.TARGET, "GITHUB_SHA": "a"*40, "GITHUB_RUN_ID": "12",
                       "GITHUB_RUN_ATTEMPT": "3", "QA_STEP_OUTCOMES": json.dumps({key:"success" for key in storage.REVIEW_STEPS})}
                with patch.dict(os.environ, env), patch.object(storage.subprocess, "check_output", side_effect=lambda args, **kw: ("a"*40 if args[-1]=="HEAD" else "b"*40)+"\n"):
                    path,size,full = storage.prepare_visual(False)
                    self.assertFalse(full)
                    self.assertEqual(path, storage.COMPACT_ARCHIVE)
                    self.assertEqual(size,pathlib.Path(path).stat().st_size)
                    with zipfile.ZipFile(path) as z:
                        self.assertEqual(set(z.namelist()), set(storage.REVIEW_SHOTS)|{storage.REVIEW_META,storage.REVIEW_METRICS,storage.BACKUP_REVIEW_METRICS,storage.NAV_REVIEW_METRICS,storage.QUICK_SETUP_METRICS,storage.EVIDENCE_MANIFEST,*storage.MODULE_REVIEW_METRICS})
                        self.assertEqual(z.read(storage.EVIDENCE_MANIFEST),manifest.read_bytes())
                        meta = json.loads(z.read(storage.REVIEW_META))
                        self.assertEqual(meta["kind"],"compact_success_report_not_full_archive")
                        self.assertEqual(meta["source_files_verified"],49)
                        self.assertEqual(meta["tree"],"b"*40)
                        for shot in storage.REVIEW_SHOTS:
                            self.assertEqual(z.read(shot),pathlib.Path(shot).read_bytes())
                    original=pathlib.Path(path).read_bytes()
                    storage.prepare_visual(False)
                    self.assertEqual(pathlib.Path(path).read_bytes(),original)
                    accepted={"id":7,"name":"client-roster-visual-review-12-3","size_in_bytes":size,"expired":False}
                    with patch.object(storage,"api",return_value={"total_count":1,"artifacts":[accepted]}), patch.object(storage,"download_verified") as verify:
                        self.assertTrue(storage.reconcile_visual(accepted["name"],False))
                        verify.assert_called_once()
                    with patch.dict(os.environ, {"QA_STEP_OUTCOMES": json.dumps({key:"failure" for key in storage.REVIEW_STEPS})}), self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    backup_metrics.write_text(json.dumps({"captures":backup_captures[:-1], "failures":[]}))
                    update_manifest()
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    backup_metrics.write_text(json.dumps({"captures":backup_captures, "failures":[]}))
                    nav_metrics.write_text(json.dumps({"captures":nav_captures,"failures":[],"saveDataDenied":False}))
                    update_manifest()
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    nav_metrics.write_text(json.dumps({"captures":nav_captures,"failures":[],"saveDataDenied":True}))
                    wizard_metrics.write_text(json.dumps({"captures":wizard_captures[:-1],"failures":[]}))
                    update_manifest()
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    wizard_metrics.write_text(json.dumps({"captures":wizard_captures,"failures":[]}))
                    for metrics_path in storage.MODULE_REVIEW_METRICS:
                        module_metrics = pathlib.Path(metrics_path)
                        original_metrics = module_metrics.read_bytes()
                        invalid = json.loads(original_metrics)
                        invalid["captures"][0]["externalCalls"] = 1
                        module_metrics.write_text(json.dumps(invalid))
                        update_manifest()
                        with self.assertRaises(ValueError):
                            storage.prepare_visual(False)
                        module_metrics.write_bytes(original_metrics)
                    missing_module = pathlib.Path(storage.MODULE_REVIEW_SHOTS[0])
                    original_module = missing_module.read_bytes()
                    missing_module.unlink()
                    update_manifest()
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    missing_module.write_bytes(original_module)
                    wizard_shot=pathlib.Path(storage.QUICK_SETUP_SHOTS[0])
                    wizard_bytes=wizard_shot.read_bytes()
                    wizard_shot.unlink()
                    update_manifest()
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    wizard_shot.write_bytes(wizard_bytes)
                    nav_shot=pathlib.Path(storage.NAV_REVIEW_SHOTS[0])
                    nav_bytes=nav_shot.read_bytes()
                    nav_shot.unlink()
                    update_manifest()
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    nav_shot.write_bytes(nav_bytes)
                    missing = pathlib.Path(storage.BACKUP_REVIEW_SHOTS[0])
                    existing = missing.read_bytes()
                    missing.unlink()
                    update_manifest()
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    missing.write_bytes(existing)
                    update_manifest()
                    (source/"other.bin").write_bytes(b"tampered")
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
                    (source/"other.bin").unlink()
                    (source/"monitoring-390-dark.png").unlink()
                    update_manifest()
                    with self.assertRaises(ValueError):
                        storage.prepare_visual(False)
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
                artifact(3, 350, 1, "jupiterbd-android-release-sha")]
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
