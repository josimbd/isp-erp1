import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch


probe = runpy.run_path(str(Path(__file__).with_name("oracle-recovery-storage-preflight.py")))
preflight = probe["preflight"]
Blocked = probe["Blocked"]


@unittest.skipIf(os.geteuid() == 0, "must run preflight tests as non-root")
class RecoveryPreflightTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name) / "volume"
        self.base.mkdir(mode=0o700)
        self.recovery = self.base / "recovery-sandbox"
        self.recovery.mkdir(mode=0o700)
        self.original = self.base / "original-marker"
        self.original.write_bytes(b"unrelated synthetic source")

    def identity(self, fd):
        return 2 if Path(os.readlink(f"/proc/self/fd/{fd}")) in (self.base, self.recovery) else 1

    def run_probe(self, **kwargs):
        return preflight(str(self.base), 8192, mount_identity=self.identity,
                         full_mount=lambda mount: mount == 2, **kwargs)

    def test_requires_actual_distinct_mount_with_kernel_checks(self):
        with self.assertRaisesRegex(Blocked, "expected-data-volume-not-mounted"):
            preflight(str(self.base), 8192)

    def test_fixture_mount_with_real_directory_checks_and_no_writes(self):
        capacity = os.statvfs(self.recovery)
        self.assertGreater(capacity.f_bavail, 0)
        disk = os.statvfs_result((4096, 4096, 1048576, 786432, 786432, 8000, 7000, 7000, 0, 255))
        with patch.object(os, "fstatvfs", return_value=disk):
            result = self.run_probe()
        self.assertEqual(result["result"], "preflight-pass")
        self.assertFalse(result["independent_failure_domain"])
        self.assertEqual(result["writes"], 0)
        self.assertFalse(any(self.recovery.iterdir()))
        self.assertEqual(self.original.read_bytes(), b"unrelated synthetic source")

    def test_refuses_nonprivate_directory(self):
        self.recovery.chmod(0o750)
        with self.assertRaisesRegex(Blocked, "mode-0700"):
            self.run_probe()

    def test_refuses_symlink_destination(self):
        self.recovery.rmdir()
        self.recovery.symlink_to(self.original.parent, target_is_directory=True)
        with self.assertRaises(OSError):
            self.run_probe()

    def test_refuses_insufficient_space(self):
        disk = os.statvfs_result((4096, 4096, 1048576, 16384, 16384, 8000, 7000, 7000, 0, 255))
        with patch.object(os, "fstatvfs", return_value=disk):
            with self.assertRaisesRegex(Blocked, "headroom"):
                self.run_probe()

    def test_refuses_unexpected_submount(self):
        with self.assertRaisesRegex(Blocked, "unexpected-recovery-submount"):
            preflight(str(self.base), 8192, full_mount=lambda _: True,
                      mount_identity=lambda fd: (
                          3 if Path(os.readlink(f"/proc/self/fd/{fd}")) == self.recovery
                          else self.identity(fd)))


if __name__ == "__main__":
    unittest.main()
