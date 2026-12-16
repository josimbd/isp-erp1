#!/usr/bin/env python3
"""Run repository regression entrypoints with synthetic fixtures on the build host."""
import os
from pathlib import Path
import subprocess
import sys

root = Path.cwd()
phase = sys.argv[1]
after_build = {"test-worker-navigation.mjs", "test-portable-runtime.mjs",
               "test-client-registration.mjs", "test-client-import-browser.mjs"}
schema_test = "test-white-label-schema.py"
files = sorted([*root.glob("scripts/test-*"), *root.glob("tests/*.test.ts"),
                *root.glob("apps/control-plane/test*"), root/"tools/oracle-receiver/test_receiver.py"],
               key=lambda path: (path.name != schema_test, path))
for f in files:
    if f.suffix not in {".mjs", ".cjs", ".ts", ".py"} or f.name == "test-settings-sidebar-resize.cjs":
        continue  # invoked by the client-roster Chromium suite
    if (f.name in after_build) != (phase == "post"):
        continue
    rel = f.relative_to(root).as_posix()
    print("Checking " + rel, flush=True)
    cmd = [sys.executable] if f.suffix == ".py" else ["node","--experimental-vm-modules"]
    if f.suffix == ".ts":
        cmd.append("--test")
    invocation = [*cmd, rel]
    if f.name == schema_test:
        invocation = [os.environ.get("ORACLE_SCHEMA_PYTHON", sys.executable), "-I", rel]
    elif f.name == "test-r5-monitor-import.py":
        invocation = ["bash", "scripts/oracle-deploy/chr-regression.sh"]
    # This entrypoint runs the complete serial Chromium matrix, including the
    # connection-status suite. Keep the ordinary regression budget unchanged.
    deadline = 1800 if rel == "scripts/test-client-roster-browser.cjs" else 1200
    detail = rel
    try:
        result = subprocess.run(invocation, timeout=deadline)
        failed = bool(result.returncode)
    except subprocess.TimeoutExpired:
        failed = True
        detail = rel + "/timeout-" + str(deadline) + "s"
        print("Regression deadline exceeded: " + detail, file=sys.stderr, flush=True)
    if failed:
        if "STATE_DIRECTORY" in os.environ:
            subprocess.run([sys.executable, "/usr/local/lib/jupiter-oracle-deploy/events.py",
                os.environ["STATE_DIRECTORY"], os.environ["VITE_JUPITERBD_RELEASE_SHA"],
                "regression", "failed", detail], check=True)
        sys.exit(1)
if phase == "pre":
    subprocess.run([sys.executable, "scripts/mikrotik/oracle-host-controller.py", "--self-test"], check=True)
