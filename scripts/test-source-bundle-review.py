#!/usr/bin/env python3
"""Local synthetic Git objects only. No checkout or deployment is performed by the verifier."""
import hashlib
import importlib.util
import os
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("source_bundle", ROOT / "tools/disaster-recovery/source_bundle.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class BundleReview(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name)
        self.repo = self.root / "source"
        self.repo.mkdir()
        self.env = {"PATH": "/usr/bin:/bin", "HOME": str(self.root), "LC_ALL": "C",
                    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
        self.git("init", "-b", "main", "--object-format=sha1")
        self.git("config", "user.name", "Synthetic Test")
        self.git("config", "user.email", "fixture@example.invalid")
        (self.repo / "source.txt").write_text("baseline")
        self.git("add", "source.txt")
        self.git("commit", "-m", "baseline")
        self.base = self.git("rev-parse", "HEAD")
        (self.repo / "source.txt").write_text("candidate")
        self.git("commit", "-am", "candidate")
        self.head = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.bundle = self.make_bundle("full.bundle", "HEAD")

    def tearDown(self):
        self.temp.cleanup()

    def git(self, *args, cwd=None):
        return subprocess.check_output(["git", *args], cwd=cwd or self.repo,
                                       env=self.env, stderr=subprocess.DEVNULL, text=True).strip()

    def make_bundle(self, name, *refs):
        p = self.root / name
        self.git("bundle", "create", "--version=2", str(p), *refs)
        p.chmod(0o600)
        return p

    def check(self, bundle=None, **overrides):
        p = bundle or self.bundle
        args = dict(source=p, sha256=hashlib.sha256(p.read_bytes()).hexdigest(),
                    candidate=self.head, baseline=self.base, expected_tree=self.tree,
                    max_bytes=1024*1024, timeout=20)
        args.update(overrides)
        return mod.verify_bundle(**args)

    def test_exact_full_history_read_only(self):
        before = self.bundle.read_bytes()
        (self.repo / "untracked-fixture").write_text("not bundled")
        state = self.git("status", "--porcelain")
        with patch.dict(os.environ, {"GIT_DIR": str(self.repo / ".git"), "GIT_CONFIG_COUNT": "1",
                                    "GIT_CONFIG_KEY_0": "core.hooksPath", "GIT_CONFIG_VALUE_0": "/not-used",
                                    "GIT_OBJECT_DIRECTORY": "/nonexistent"}):
            r = self.check()
        self.assertEqual(r["tree"], self.tree)
        self.assertTrue(r["source_bundle_verified"] and r["full_history"] and r["fsck"])
        self.assertFalse(r["production_ready"] or r["remote_apply_authorized"] or r["source_approval_verified"])
        self.assertEqual(self.git("status", "--porcelain"), state)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.head)
        self.assertEqual(self.bundle.read_bytes(), before)

    def test_pins_visibility_and_limits(self):
        for overrides in [{"sha256": "a"*64}, {"candidate": self.base},
                          {"expected_tree": "a"*40}, {"baseline": "a"*40},
                          {"max_bytes": 1}, {"timeout": 0}, {"candidate": "HEAD"}]:
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                self.check(**overrides)
        self.bundle.chmod(0o644)
        with self.assertRaises(ValueError):
            self.check()
        self.bundle.chmod(0o600)
        link = self.root / "alias"
        link.symlink_to(self.bundle)
        with self.assertRaises(ValueError):
            self.check(link)

    def test_thin_extra_refs_corruption_and_nonancestor(self):
        thin = self.make_bundle("thin.bundle", "HEAD", "^"+self.base)
        multi = self.make_bundle("multi.bundle", "HEAD", "main")
        p = self.root / "corrupt.bundle"
        data = bytearray(self.bundle.read_bytes())
        data[-10] ^= 1
        p.write_bytes(data)
        p.chmod(0o600)
        for candidate in [thin, multi, p]:
            with self.subTest(name=candidate.name), self.assertRaises(ValueError):
                self.check(candidate)
        self.git("checkout", "--detach", self.base)
        (self.repo / "source.txt").write_text("unrelated side")
        self.git("commit", "-am", "side")
        side = self.git("rev-parse", "HEAD")
        # Include the divergent commit as a separate ref: receipt is denied
        # even if it supplies all objects and the expected HEAD.
        self.git("branch", "side", side)
        self.git("checkout", "main")
        divergent = self.make_bundle("divergent.bundle", "HEAD", "side")
        with self.assertRaises(ValueError):
            self.check(divergent, baseline=side)
        # A forged header can also hide an unrelated commit inside the pack.
        pack = subprocess.check_output(["git", "pack-objects", "--stdout", "--revs"],
                                       cwd=self.repo, env=self.env,
                                       input=(self.head+"\n"+side+"\n").encode())
        hidden = self.root / "hidden.bundle"
        hidden.write_bytes(("# v2 git bundle\n"+self.head+" HEAD\n\n").encode()+pack)
        hidden.chmod(0o600)
        with self.assertRaisesRegex(ValueError, "Unexpected unreachable"):
            self.check(hidden)
        with self.assertRaisesRegex(ValueError, "merge-base"):
            self.check(hidden, baseline=side)

    def test_cli_receipt_and_failure(self):
        cmd = ["python3", str(ROOT / "tools/disaster-recovery/source_bundle.py"), str(self.bundle),
               "--sha256", hashlib.sha256(self.bundle.read_bytes()).hexdigest(),
               "--candidate", self.head, "--baseline", self.base, "--tree", self.tree,
               "--max-bytes", "1048576", "--timeout", "20"]
        result = subprocess.run(cmd, capture_output=True, text=True, check=True)
        self.assertIn('"production_ready": false', result.stdout)
        cmd[-1] = "0"
        result = subprocess.run(cmd, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertNotIn(str(self.bundle), result.stderr)


if __name__ == "__main__":
    unittest.main()
