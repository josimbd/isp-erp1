#!/usr/bin/env python3
"""Exercise the owner handoff on synthetic Git, HTTP and systemd surfaces."""
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parent
BASH = str(Path(os.environ.get("ProgramFiles", "C:/Program Files"), "Git/bin/bash.exe")) if os.name == "nt" else shutil.which("bash")
COMMIT = "a" * 40
PRIOR = "b" * 40
APPROVED = "e" * 40
LIVE_DESIGN = "8" * 64
APPROVED_DESIGN = "9" * 64
EXPECTED = "c" * 64
ARCHIVE = "d" * 64
# Match the reviewed launcher pinned by oracle-owner-release.sh. Do not
# derive this from the working tree or accept a different launcher on drift.
LAUNCHER = "5a4880eb8b14a12b56e583d5966d5cb5102b112b"


class OwnerHandoff(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.bin = self.base / "bin"
        self.bin.mkdir()
        self.trace = self.base / "trace"
        self.approval_args = self.base / "approval-args"
        self.ci = self.base / "ci.json"
        self.launcher = LAUNCHER
        self.prior = PRIOR
        self.allow_source = "true"
        original = (SCRIPTS / "oracle-owner-release.sh").read_text(encoding="utf8")
        # Redirect fixed host paths and privileged checks only in this disposable copy.
        test_source = original.replace("set -euo pipefail", 'set -euo pipefail\ncd "$FIXTURE"\nexport PATH="$PWD/bin:$PATH"').replace("cd /opt/jupiterbd/isp-erp", 'cd "$FIXTURE"').replace(
            ". /usr/local/lib/jupiter-oracle-deploy/repository.sh", '. "$FIXTURE/repository.sh"')
        self.script = self.base / "owner.sh"
        self.script.write_bytes(test_source.replace("[[ $EUID != 0 ]]", "[[ 1 != 0 ]]").encode())
        (self.base / "repository.sh").write_bytes(b'''
check_erp_checkout() { return 0; }
owner_design_fingerprint() {
  case "$2" in
    "$FIXTURE_COMMIT") echo "$FIXTURE_DESIGN" ;;
    "$FIXTURE_PRIOR") echo "$FIXTURE_LIVE_DESIGN" ;;
    "$FIXTURE_APPROVED") echo "$FIXTURE_APPROVED_DESIGN" ;;
    *) return 1 ;;
  esac
}
''')
        # Use the actual pinned launcher bytes for hashing. Intercept only its Bash invocation.
        self.cmd("git", r'''
case "$*" in
 "fetch --no-tags --no-recurse-submodules origin refs/heads/main") exit 0 ;;
 "rev-parse --verify FETCH_HEAD^{commit}") echo "$FIXTURE_MAIN" ;;
 "merge-base --is-ancestor "*)
   [[ $FIXTURE_ANCESTOR == true && $3 != "$FIXTURE_UNRELATED" ]] || exit 1
   [[ $3 == "$4" || $4 == "$FIXTURE_COMMIT" || ( $3 == "$FIXTURE_PRIOR" && $4 == "$FIXTURE_APPROVED" ) ]] ;;
 "rev-parse --is-shallow-repository") echo false ;;
 "rev-parse "*":scripts/oracle-pinned-release.sh") echo "$FIXTURE_LAUNCHER" ;;
 "cat-file blob "*) cat "$FIXTURE_LAUNCHER_PATH" ;;
 "ls-remote --exit-code origin refs/heads/main") printf '%s\trefs/heads/main\n' "$FIXTURE_MAIN" ;;
 *) exit 91 ;;
esac
''')
        self.cmd("bash", r'''
cat >/dev/null
[[ $1 == -s && $2 == -- && $3 == "$FIXTURE_COMMIT" && $4 == "$FIXTURE_ARCHIVE" && $5 == 4cef4754dcb4078128b3ce8bc10269a8 && $6 == --verify ]] || exit 92
echo verify >> "$FIXTURE_TRACE"
''')
        self.cmd("curl", r'''
case "$*" in
 *https://erp.jupiterbd.net/api/dashboard*) printf 'HTTP/2 401\r\nx-jupiter-release-sha: %s\r\n' "$FIXTURE_LIVE" ;;
 *"https://api.github.com/repos/jupiteronlinebd-oss/isp-erp/actions/workflows/fast-erp-checks.yml/runs?event=push&branch=main&head_sha=$FIXTURE_COMMIT&per_page=1"*)
  echo ci >> "$FIXTURE_TRACE"
  cat "$FIXTURE_CI" ;;
 *) exit 93 ;;
esac
''')
        self.cmd("systemctl", 'echo systemctl >> "$FIXTURE_TRACE"; exit 3')
        # Never run sudo or start/stop any real service; a green CI reaches this marker.
        self.cmd("sudo", r'''
echo sudo >> "$FIXTURE_TRACE"
if [[ $1 == /bin/bash && $2 == -euc && $4 == approve-studio ]]; then
  shift 4
  printf '%s\n' "$@" > "$FIXTURE_APPROVAL_ARGS"
fi
exit 76
''')
        self.cmd("python3", 'exec ' + shlex.quote(Path(sys.executable).as_posix()) + ' "$@"')
        self.run_info = {
            "head_sha": COMMIT, "head_branch": "main", "event": "push",
            "path": ".github/workflows/fast-erp-checks.yml", "status": "completed",
            "conclusion": "success", "html_url": "https://github.com/example/fixture",
        }

    def cmd(self, name, source):
        p = self.bin / name
        p.write_bytes(("#!/bin/bash\n" + source + "\n").encode())
        p.chmod(0o700)

    def invoke(self, mode="APPROVE_AND_DEPLOY", main=COMMIT, valid_ci=True, args=(PRIOR,), unrelated=""):
        self.trace.write_bytes(b"")
        self.approval_args.unlink(missing_ok=True)
        with tempfile.TemporaryDirectory() as scratch:
            launcher = Path(scratch, "launcher")
            launcher.write_bytes((SCRIPTS / "oracle-pinned-release.sh").read_bytes().replace(b"\r\n", b"\n"))
            self.ci.write_text(json.dumps({"workflow_runs": [self.run_info]} if valid_ci else {"workflow_runs": []}))
            env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                       FIXTURE=self.base.as_posix(), FIXTURE_TRACE=self.trace.as_posix(),
                       FIXTURE_LAUNCHER=self.launcher, FIXTURE_LAUNCHER_PATH=launcher.as_posix(),
                       FIXTURE_MAIN=main, FIXTURE_COMMIT=COMMIT, FIXTURE_ARCHIVE=ARCHIVE,
                       FIXTURE_PRIOR=PRIOR, FIXTURE_LIVE_DESIGN=LIVE_DESIGN,
                       FIXTURE_APPROVED=APPROVED, FIXTURE_APPROVED_DESIGN=APPROVED_DESIGN,
                       FIXTURE_UNRELATED=unrelated, FIXTURE_APPROVAL_ARGS=self.approval_args.as_posix(),
                       FIXTURE_CI=self.ci.as_posix(), FIXTURE_LIVE=self.prior,
                       FIXTURE_DESIGN=EXPECTED, FIXTURE_ANCESTOR=self.allow_source)
            return subprocess.run([BASH, self.script.as_posix(), mode, COMMIT, EXPECTED, ARCHIVE, *args],
                                  env=env, capture_output=True, text=True)

    def test_verify_pins_without_ci_or_services(self):
        result = self.invoke("--verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.trace.read_text().splitlines(), ["verify"])

    def test_mismatched_launcher_stops_before_verification(self):
        self.launcher = "f" * 40
        result = self.invoke("--verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.trace.read_text(), "")

    def test_changed_refs_and_unknown_live_hold(self):
        self.assertNotEqual(self.invoke(main="f"*40).returncode, 0)
        self.assertEqual(self.trace.read_text(), "")
        self.allow_source = "false"
        self.assertNotEqual(self.invoke().returncode, 0)
        self.assertEqual(self.trace.read_text(), "")
        self.allow_source = "true"
        self.prior = "f"*40
        self.assertNotEqual(self.invoke().returncode, 0)
        self.assertEqual(self.trace.read_text().splitlines(), ["verify"])

    def test_ci_must_be_exact_successful_push(self):
        for key, value in (("status", "in_progress"), ("conclusion", "failure"), ("event", "workflow_dispatch"),
                           ("head_branch", "topic"), ("head_sha", PRIOR), ("path", ".github/workflows/other.yml")):
            with self.subTest(key=key):
                original = self.run_info[key]
                self.run_info[key] = value
                result = self.invoke()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Release held", result.stderr)
                self.assertEqual(self.trace.read_text().splitlines(), ["verify", "ci"])
                self.run_info[key] = original
        self.assertNotEqual(self.invoke(valid_ci=False).returncode, 0)
        self.assertEqual(self.trace.read_text().splitlines(), ["verify", "ci"])

    def test_green_run_reaches_explicit_owner_step(self):
        result = self.invoke()
        self.assertEqual(result.returncode, 76, result.stderr)
        self.assertEqual(self.trace.read_text().splitlines(), ["verify", "ci", "systemctl", "sudo"])
        self.assertEqual(self.approval_args.read_text().splitlines(), [LIVE_DESIGN, EXPECTED, COMMIT, PRIOR])

    def test_live_and_approved_design_can_have_separate_commits(self):
        args = ("--approved-design", APPROVED, APPROVED_DESIGN, PRIOR)
        result = self.invoke(args=args)
        self.assertEqual(result.returncode, 76, result.stderr)
        self.assertEqual(self.trace.read_text().splitlines(), ["verify", "ci", "systemctl", "sudo"])
        self.assertEqual(self.approval_args.read_text().splitlines(), [APPROVED_DESIGN, EXPECTED, COMMIT, APPROVED])

        # An approved design commit alone does not authorize it as the live Worker.
        self.prior = APPROVED
        result = self.invoke(args=args)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("sudo", self.trace.read_text())
        self.assertFalse(self.approval_args.exists())

    def test_invalid_predecessor_holds_before_privileged_operations(self):
        pin = ("--approved-design", APPROVED, APPROVED_DESIGN)
        for args, unrelated in [
            (pin, ""),                                     # live allowlist missing
            (("--approved-design",), ""),                 # predecessor arguments missing
            (("--approved-design", "bad", APPROVED_DESIGN, PRIOR), ""),
            (("--approved-design", APPROVED, "bad", PRIOR), ""),
            (("--approved-design", APPROVED, LIVE_DESIGN, PRIOR), ""),
            (("--approved-design", COMMIT, EXPECTED, PRIOR), ""),
            ((*pin, PRIOR), APPROVED),                    # approved commit off candidate history
            ((*pin, PRIOR), PRIOR),                       # live commit off candidate history
        ]:
            with self.subTest(args=args, unrelated=unrelated):
                result = self.invoke(args=args, unrelated=unrelated)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("systemctl", self.trace.read_text())
                self.assertNotIn("sudo", self.trace.read_text())
                self.assertFalse(self.approval_args.exists())


if __name__ == "__main__":
    unittest.main()
