import argparse
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import shutil
import tempfile
import time
import socket
import zipfile
import sys
import urllib.error
import urllib.request
import urllib.parse

CAP = 400_000_000
ADMISSION_CAP = 380_000_000
REPORT_CAP = 5_000_000
TARGET = "josimbd/isp-erp1"
EVIDENCE_DIR = "artifacts/client-roster"
EVIDENCE_MANIFEST = "artifacts/client-roster-sha256.txt"
COMPLETE_ARCHIVE = "artifacts/client-roster-complete.zip"
TRANSIENT_HTTP = {429, 500, 502, 503, 504}


def transient(error):
    if isinstance(error, urllib.error.HTTPError):
        return error.code in TRANSIENT_HTTP
    if isinstance(error, urllib.error.URLError):
        error = error.reason
    return isinstance(error, (TimeoutError, socket.timeout, ConnectionResetError, ConnectionAbortedError))


def retry_read(operation, label, pause=time.sleep):
    for attempt in range(1, 4):
        try:
            return operation()
        except OSError as error:
            if attempt == 3 or not transient(error):
                raise
            status = error.code if isinstance(error, urllib.error.HTTPError) else type(error).__name__
            report(f"{label}: transient {status}; retry {attempt + 1}/3")
            pause(2 ** (attempt - 1))


def api(method, path):
    repo = os.environ["GITHUB_REPOSITORY"]
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
        raise ValueError("Invalid repository")
    req = urllib.request.Request(
        "https://api.github.com/repos/" + repo + path,
        method=method,
        headers={"Accept": "application/vnd.github+json",
                 "Authorization": "Bearer " + os.environ["GH_TOKEN"],
                 "X-GitHub-Api-Version": "2022-11-28"},
    )
    def request():
        with urllib.request.urlopen(req, timeout=30) as response:
            if method == "DELETE":
                if response.status != 204:
                    raise RuntimeError("Unexpected deletion response")
                return None
            return json.load(response)
    # Never replay DELETE after an unknown outcome.
    return retry_read(request, "Artifact inventory") if method == "GET" else request()


def list_artifacts(request=api):
    items = {}
    for page in range(1, 1001):
        data = request("GET", f"/actions/artifacts?per_page=100&page={page}")
        chunk = data["artifacts"]
        for a in chunk:
            if (not isinstance(a["id"], int) or a["id"] in items
                    or not isinstance(a["size_in_bytes"], int) or a["size_in_bytes"] < 0):
                raise ValueError("Unstable or invalid artifact inventory")
            items[a["id"]] = a
        if len(chunk) < 100:
            if len(items) != data["total_count"]:
                raise ValueError("Artifact inventory changed during pagination")
            return list(items.values())
    raise ValueError("Artifact inventory exceeded page limit")


def size(items):
    return sum(a["size_in_bytes"] for a in items)


def created(a):
    return dt.datetime.fromisoformat(a["created_at"].replace("Z", "+00:00"))


def disposable(a):
    # Only QA evidence is purgeable; signed release and recovery artifacts are never deleted here.
    return bool(re.fullmatch(r"client-roster-visual-review(?:-[0-9]+-[0-9]+)?", a["name"]))


def cleanup_plan(items, now):
    cutoff = now - dt.timedelta(days=30)
    remaining = size(items)
    planned = []
    for a in sorted(items, key=lambda x: (created(x), x["id"])):
        if disposable(a) and (created(a) <= cutoff or remaining >= CAP):
            planned.append(a)
            remaining -= a["size_in_bytes"]
    return planned, remaining


def report(line):
    print(line)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(line + "\n")


def output(key, value):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        if "\n" in value:
            f.write(f"{key}<<ARTIFACT_PATHS\n{value}\nARTIFACT_PATHS\n")
        else:
            f.write(f"{key}={value}\n")


def admitted(total, proposed):
    # Reserve headroom for concurrent jobs and compression/metadata overhead.
    return proposed >= 0 and total + proposed + 1_000_000 < ADMISSION_CAP


def evidence_paths():
    if os.environ.get("ERP_BROWSER_EVIDENCE_DIR", EVIDENCE_DIR) != EVIDENCE_DIR:
        raise ValueError("Noncanonical evidence directory")
    if os.environ.get("ERP_BROWSER_EVIDENCE_MANIFEST", EVIDENCE_MANIFEST) != EVIDENCE_MANIFEST:
        raise ValueError("Noncanonical evidence manifest")
    source = pathlib.Path(EVIDENCE_DIR)
    manifest = pathlib.Path(EVIDENCE_MANIFEST)
    if (source.parent.is_symlink() or source.is_symlink() or manifest.is_symlink()
            or not source.is_dir() or not manifest.is_file()):
        raise ValueError("Missing or unsafe synthetic evidence")
    return source, manifest


def hash_stream(stream):
    digest = hashlib.sha256()
    for part in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(part)
    return digest.hexdigest()


def exact_manifest(source, manifest):
    entries = {}
    for line in manifest.read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([a-f0-9]{64})  (artifacts/client-roster/.+)", line)
        if not match:
            raise ValueError("Invalid evidence manifest record")
        digest, name = match.groups()
        if (any(part in ("", ".", "..") for part in name.split("/"))
                or any(c in name for c in ("\\", ":")) or any(ord(c) < 32 for c in name)
                or name in entries):
            raise ValueError("Unsafe or duplicate evidence manifest path")
        entries[name] = digest
    files = {}
    for path in source.rglob("*"):
        if path.is_symlink() or not (path.is_file() or path.is_dir()):
            raise ValueError("Non-regular evidence entry")
        if path.is_file():
            files[path.as_posix()] = path
    if not entries or set(files) != set(entries):
        raise ValueError("Evidence manifest inventory mismatch")
    return entries, files


def verify_archive(archive, entries, manifest_bytes):
    with zipfile.ZipFile(archive) as z:
        names = z.namelist()
        expected = set(entries) | {EVIDENCE_MANIFEST}
        if len(names) != len(expected) or set(names) != expected:
            raise ValueError("Archive inventory mismatch")
        if z.read(EVIDENCE_MANIFEST) != manifest_bytes:
            raise ValueError("Archive manifest mismatch")
        for name, digest in entries.items():
            with z.open(name) as member:
                if hash_stream(member) != digest:
                    raise ValueError("Archive evidence hash mismatch")


def complete_archive(source, manifest):
    entries, files = exact_manifest(source, manifest)
    manifest_bytes = manifest.read_bytes()
    dest = pathlib.Path(COMPLETE_ARCHIVE)
    if dest.is_symlink():
        raise ValueError("Unsafe evidence archive destination")
    with tempfile.NamedTemporaryFile(dir=dest.parent, prefix="evidence-", suffix=".zip", delete=False) as temp:
        tmp = pathlib.Path(temp.name)
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for name in sorted(set(entries) | {EVIDENCE_MANIFEST}):
                if name == EVIDENCE_MANIFEST:
                    data = manifest_bytes
                else:
                    data = files[name].read_bytes()
                    if hashlib.sha256(data).hexdigest() != entries[name]:
                        raise ValueError("Evidence changed after manifest generation")
                info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        verify_archive(tmp, entries, manifest_bytes)
        tmp.replace(dest)
        report(f"Complete evidence archive verified: {len(entries)} files; {dest.stat().st_size} bytes")
        return str(dest), dest.stat().st_size, True
    finally:
        tmp.unlink(missing_ok=True)


def prepare_visual(cache_ok, failed):
    source, manifest = evidence_paths()
    if not cache_ok:
        # The measured inner ZIP is uploaded as a single stored outer member.
        # The existing one-MB admission reserve covers the outer ZIP overhead.
        return complete_archive(source, manifest)
    entries, files = exact_manifest(source, manifest)
    for name, path in files.items():
        with path.open("rb") as stream:
            if hash_stream(stream) != entries[name]:
                raise ValueError("Evidence changed after manifest generation")
    dest = pathlib.Path("artifacts/client-roster-report")
    dest.mkdir(exist_ok=True)
    shutil.copyfile(manifest, dest / "sha256.txt")
    used = manifest.stat().st_size
    if failed:
        shots = sorted((p for p in source.rglob("*.png") if p.is_file()),
                       key=lambda p: p.stat().st_mtime_ns, reverse=True)
        count = 0
        for p in shots:
            n = p.stat().st_size
            if count == 3:
                break
            if used + n <= REPORT_CAP:
                shutil.copyfile(p, dest / f"failure-context-{count+1}.png")
                used += n
                count += 1
    return str(dest) + "/", used, False


class NoTokenRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, url):
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme != "https" or parsed.username or parsed.password:
            raise ValueError("Unsafe artifact download redirect")
        redirected = super().redirect_request(req, fp, code, msg, headers, url)
        if redirected and parsed.hostname != "api.github.com":
            redirected.remove_header("Authorization")
        return redirected


def download_verified(artifact_id, archive):
    maximum = archive.stat().st_size + 1_000_000
    req = urllib.request.Request(
        f"https://api.github.com/repos/{TARGET}/actions/artifacts/{artifact_id}/zip",
        headers={"Accept": "application/vnd.github+json",
                 "Authorization": "Bearer " + os.environ["GH_TOKEN"],
                 "X-GitHub-Api-Version": "2022-11-28"})
    with tempfile.TemporaryDirectory() as folder:
        path = pathlib.Path(folder) / "readback.zip"
        def read():
            with urllib.request.build_opener(NoTokenRedirect).open(req, timeout=30) as response, path.open("wb") as dest:
                total = 0
                for part in iter(lambda: response.read(1024 * 1024), b""):
                    total += len(part)
                    if total > maximum:
                        raise ValueError("Artifact readback exceeds measured archive reserve")
                    dest.write(part)
        retry_read(read, "Artifact readback")
        with zipfile.ZipFile(path) as outer, archive.open("rb") as original:
            if outer.namelist() != [archive.name]:
                raise ValueError("Accepted artifact archive inventory mismatch")
            if outer.getinfo(archive.name).file_size != archive.stat().st_size:
                raise ValueError("Accepted artifact archive size mismatch")
            with outer.open(archive.name) as member:
                if hash_stream(member) != hash_stream(original):
                    raise ValueError("Accepted artifact archive digest mismatch")


def reconcile_visual(name):
    if os.environ["GITHUB_REPOSITORY"] != TARGET:
        raise ValueError("Wrong artifact repository")
    run = int(os.environ["GITHUB_RUN_ID"])
    attempt = int(os.environ["GITHUB_RUN_ATTEMPT"])
    expected = f"client-roster-visual-review-{run}-{attempt}"
    if run <= 0 or attempt <= 0 or name != expected:
        raise ValueError("Unexpected run/attempt evidence artifact")
    source, manifest = evidence_paths()
    archive = pathlib.Path(COMPLETE_ARCHIVE)
    if not archive.is_file() or archive.is_symlink():
        raise ValueError("Missing or unsafe verified evidence archive")
    entries, _ = exact_manifest(source, manifest)
    verify_archive(archive, entries, manifest.read_bytes())
    data = api("GET", f"/actions/runs/{run}/artifacts?per_page=100")
    artifacts = data["artifacts"]
    if len(artifacts) != data["total_count"]:
        raise ValueError("Incomplete run artifact inventory")
    matches = [a for a in artifacts if a["name"] == name]
    if not matches:
        # Upload action failure has no trustworthy structured failure category.
        # Absence alone is not evidence of a transient failure or a safe retry.
        report("No accepted exact artifact found; unknown upload outcome remains failed")
        return False
    if len(matches) != 1:
        raise ValueError("Ambiguous accepted artifact identity")
    artifact = matches[0]
    if (artifact["expired"] or type(artifact["id"]) is not int or artifact["id"] <= 0
            or type(artifact["size_in_bytes"]) is not int
            or not 0 < artifact["size_in_bytes"] <= archive.stat().st_size + 1_000_000):
        raise ValueError("Invalid accepted artifact")
    download_verified(artifact["id"], archive)
    report("Ambiguous upload reconciled: exact accepted artifact and complete ZIP digest verified")
    return True


def main(argv=None):
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="mode", required=True)
    c = sub.add_parser("cleanup")
    c.add_argument("--dry-run", action="store_true")
    g = sub.add_parser("guard")
    g.add_argument("--reserve", type=int, required=True)
    v = sub.add_parser("visual")
    v.add_argument("--cache-ok", choices=("true", "false"), required=True)
    v.add_argument("--failed", choices=("true", "false"), required=True)
    r = sub.add_parser("reconcile")
    r.add_argument("--name", required=True)
    args = p.parse_args(argv)
    if args.mode == "reconcile":
        try:
            accepted = reconcile_visual(args.name)
        except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
            report(f"Accepted artifact could not be verified ({type(error).__name__})")
            accepted = False
        output("accepted", str(accepted).lower())
        return 0 if accepted else 1
    if args.mode == "cleanup":
        if os.environ["GITHUB_REPOSITORY"] != TARGET or os.environ.get("GITHUB_REF") != "refs/heads/main":
            raise RuntimeError("Cleanup is restricted to the approved target default branch")
        items = list_artifacts()
        now = dt.datetime.now(dt.timezone.utc)
        planned, remaining = cleanup_plan(items, now)
        report(f"Artifact occupancy: {size(items)/1e6:.2f} MB; {'dry-run' if args.dry_run else 'cleanup'} candidates: {len(planned)}")
        if not args.dry_run:
            for a in planned:
                api("DELETE", f"/actions/artifacts/{a['id']}")
            remaining = size(list_artifacts())
        report(f"{'Projected' if args.dry_run else 'Verified'} artifact occupancy: {remaining/1e6:.2f} MB")
        if remaining >= CAP:
            raise RuntimeError("Protected or concurrently created artifacts keep storage above the cap; no protected files deleted")
        return 0
    full = False
    if args.mode == "visual":
        path, proposed, full = prepare_visual(args.cache_ok == "true", args.failed == "true")
        output("path", path)
        output("full", str(full).lower())
    else:
        proposed = args.reserve
    try:
        total = size(list_artifacts())
        allowed = admitted(total, proposed)
        report(f"Artifact occupancy: {total/1e6:.2f} MB; requested {proposed/1e6:.2f} MB; upload allowed: {allowed}")
    except (OSError, ValueError, KeyError, urllib.error.HTTPError) as e:
        report(f"Artifact inventory unavailable ({type(e).__name__}); upload skipped")
        allowed = False
    output("allow", str(allowed).lower())
    return 0 if allowed or args.mode == "visual" else 1


if __name__ == "__main__":
    sys.exit(main())
