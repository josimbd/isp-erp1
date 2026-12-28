#!/usr/bin/env python3
"""Verify a private, full-history source bundle offline; never publish or restore it."""
import argparse
import hashlib
import json
import os
import pathlib
import re
import resource
import signal
import stat
import subprocess
import tempfile

OID = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"[0-9a-f]{64}")


def copy_bundle(source, target, digest, limit):
    path = pathlib.Path(source).absolute()
    if path.resolve(strict=True) != path:
        raise ValueError("Bundle must be a private regular file, not a link")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, "rb") as inp:
        st = os.fstat(inp.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077 or not 0 < st.st_size <= limit:
            raise ValueError("Owned private bundle within the approved size limit required")
        sha = hashlib.sha256()
        size = 0
        with target.open("xb") as out:
            os.chmod(target, 0o600)
            while data := inp.read(1024 * 1024):
                size += len(data)
                if size > limit:
                    raise ValueError("Bundle exceeded the approved size limit")
                sha.update(data)
                out.write(data)
        if size != st.st_size or sha.hexdigest() != digest:
            raise ValueError("Bundle SHA-256 mismatch or changed size")
        return size


def check_header(bundle, candidate):
    with bundle.open("rb") as inp:
        # The offline format deliberately excludes thin bundles, extra refs and
        # unknown capabilities: no external object source may satisfy a gap.
        if inp.readline(128) != b"# v2 git bundle\n":
            raise ValueError("Expected a full SHA-1 Git bundle v2")
        if inp.readline(128) != f"{candidate} HEAD\n".encode("ascii") or inp.readline(3) != b"\n":
            raise ValueError("Bundle must advertise only the pinned HEAD, with no prerequisites")
        if inp.read(4) != b"PACK":
            raise ValueError("Git bundle pack is missing")


def verify_bundle(source, sha256, candidate, baseline, expected_tree, max_bytes, timeout):
    if not DIGEST.fullmatch(sha256) or not all(OID.fullmatch(value) for value in (candidate, baseline, expected_tree)):
        raise ValueError("Pin the bundle SHA-256, candidate, trusted baseline and expected tree")
    if not 1 <= max_bytes <= 1024**3 or not 1 <= timeout <= 300:
        raise ValueError("Explicit bounded size and command timeout required")
    with tempfile.TemporaryDirectory(prefix="erp-source-review-") as folder:
        root = pathlib.Path(folder)
        bundle = root / "source.bundle"
        size = copy_bundle(source, bundle, sha256, max_bytes)
        check_header(bundle, candidate)
        repo = root / "review.git"
        env = {"PATH": "/usr/bin:/bin", "HOME": str(root), "LC_ALL": "C",
               "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_NO_REPLACE_OBJECTS": "1", "GIT_ALLOW_PROTOCOL": "",
               "GIT_TERMINAL_PROMPT": "0", "GIT_NO_LAZY_FETCH": "1"}
        def bounds():
            file_limit = max(max_bytes, 1024**2)
            resource.setrlimit(resource.RLIMIT_FSIZE, (file_limit, file_limit))
            resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024**2, 1536 * 1024**2))
            resource.setrlimit(resource.RLIMIT_CPU, (timeout + 1, timeout + 1))
        def git(*args, cwd=root):
            # Fresh bare repo; no checkout, hooks, inherited Git config,
            # credentials, refs, object alternates or remote transport.
            with tempfile.TemporaryFile(dir=root) as stdout, tempfile.TemporaryFile(dir=root) as stderr:
                proc = subprocess.Popen(
                    ["git", "--no-replace-objects", "-c", "core.hooksPath=/dev/null",
                     "-c", "gc.auto=0", "-c", "maintenance.auto=false", *args],
                    cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                    start_new_session=True, preexec_fn=bounds)
                try:
                    result = proc.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                    raise
                if result:
                    raise ValueError("Offline Git verification failed: " + args[0])
                stdout.seek(0)
                output = stdout.read(1024 * 1024 + 1)
                if len(output) > 1024 * 1024:
                    raise ValueError("Offline Git verification output exceeded limit")
                return output.strip()
        git("init", "--bare", "--object-format=sha1", str(repo))
        git("bundle", "verify", str(bundle), cwd=repo)
        git("bundle", "unbundle", str(bundle), cwd=repo)
        if git("cat-file", "-t", candidate, cwd=repo) != b"commit" or git("cat-file", "-t", baseline, cwd=repo) != b"commit":
            raise ValueError("Pinned candidate and baseline must be commits")
        git("merge-base", "--is-ancestor", baseline, candidate, cwd=repo)
        tree = git("show", "-s", "--format=%T", candidate, cwd=repo).decode("ascii")
        if tree != expected_tree:
            raise ValueError("Candidate tree does not match independent review")
        git("update-ref", "refs/heads/reviewed", candidate, cwd=repo)
        git("symbolic-ref", "HEAD", "refs/heads/reviewed", cwd=repo)
        if git("fsck", "--strict", "--full", "--no-reflogs", "--unreachable", cwd=repo):
            raise ValueError("Unexpected unreachable Git objects")
        if git("for-each-ref", "--format=%(objectname) %(refname)", cwd=repo) != f"{candidate} refs/heads/reviewed".encode("ascii"):
            raise ValueError("Unexpected refs in isolated verification")
        return {"candidate": candidate, "baseline": baseline, "tree": tree,
                "sha256": sha256, "bytes": size, "full_history": True, "fsck": True,
                "source_bundle_verified": True, "source_approval_verified": False,
                "remote_apply_authorized": False, "production_ready": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle")
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--tree", required=True)
    parser.add_argument("--max-bytes", required=True, type=int)
    parser.add_argument("--timeout", required=True, type=int)
    args = parser.parse_args()
    try:
        receipt = verify_bundle(args.bundle, args.sha256, args.candidate, args.baseline,
                                args.tree, args.max_bytes, args.timeout)
    except (ValueError, OSError, subprocess.TimeoutExpired):
        parser.exit(1, "Offline bundle verification failed; no release was authorized.\n")
    print(json.dumps(receipt, sort_keys=True))


if __name__ == "__main__":
    main()
