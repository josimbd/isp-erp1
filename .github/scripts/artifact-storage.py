import argparse
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import subprocess
import tempfile
import time
import socket
import zipfile
import sys
import urllib.error
import urllib.request
import urllib.parse

CAP = 500_000_000
ADMISSION_CAP = CAP - 5_000_000
# Below the admission limit, so cleanup always frees room before an upload is refused.
CLEANUP_TARGET = CAP - 50_000_000
REPORT_CAP = 5_000_000
TARGET = "josimbd/isp-erp1"
EVIDENCE_DIR = "artifacts/client-roster"
EVIDENCE_MANIFEST = "artifacts/client-roster-sha256.txt"
COMPLETE_ARCHIVE = "artifacts/client-roster-complete.zip"
COMPACT_ARCHIVE = "artifacts/client-roster-review.zip"
REVIEW_META = "artifacts/client-roster-review.json"
REVIEW_METRICS = "artifacts/client-roster/metrics.json"
BACKUP_REVIEW_METRICS = f"{EVIDENCE_DIR}/backup-review-metrics.json"
NAV_REVIEW_METRICS = f"{EVIDENCE_DIR}/navigation-review-metrics.json"
NAV_REVIEW_VARIANTS = {("desktop-light", 1440, "light"), ("mobile-dark", 360, "dark")}
NAV_REVIEW_SHOTS = tuple(sorted(f"{EVIDENCE_DIR}/navigation-review-{name}.png"
                               for name, _, _ in NAV_REVIEW_VARIANTS))
QUICK_SETUP_METRICS = f"{EVIDENCE_DIR}/quick-setup-metrics.json"
QUICK_SETUP_VARIANTS = {(width, theme, "bn" if theme == "dark" else "en")
                        for width in (360, 1280) for theme in ("light", "dark")}
QUICK_SETUP_SHOTS = tuple(sorted(f"{EVIDENCE_DIR}/quick-setup-{width}-{theme}.png"
                                for width, theme, _ in QUICK_SETUP_VARIANTS))
BACKUP_REVIEW_VARIANTS = {(name, width, theme, language) for name, width, theme, language in (
    ("desktop-light", 1440, "light", "en"), ("desktop-dark", 1440, "dark", "en"),
    ("mobile-light", 390, "light", "bn"), ("mobile-dark", 390, "dark", "bn"))}
BACKUP_REVIEW_SHOTS = tuple(sorted(f"{EVIDENCE_DIR}/backup-review-{name}.png"
                                   for name, _, _, _ in BACKUP_REVIEW_VARIANTS))
MODULE_REVIEW_EVIDENCE = (
    ("module-health-review", ("ownerOnly", "readOnly")),
    ("module-overview-control", ("ownerOnly", "configOnly", "staleRejected")),
)
MODULE_REVIEW_METRICS = tuple(f"{EVIDENCE_DIR}/{prefix}-metrics.json" for prefix, _ in MODULE_REVIEW_EVIDENCE)
MODULE_REVIEW_SHOTS = tuple(sorted(f"{EVIDENCE_DIR}/{prefix}-{name}.png"
    for prefix, _ in MODULE_REVIEW_EVIDENCE for name, _, _, _ in BACKUP_REVIEW_VARIANTS))
REVIEW_SHOTS = tuple(f"{EVIDENCE_DIR}/{name}-{width}-{theme}.png" for name, width, theme in (
    ("customers", 360, "light"), ("customers", 1440, "dark"),
    ("billing", 360, "dark"), ("billing", 1440, "light"),
    ("monitoring", 360, "light"), ("monitoring", 1440, "dark"))) + BACKUP_REVIEW_SHOTS + NAV_REVIEW_SHOTS + QUICK_SETUP_SHOTS + MODULE_REVIEW_SHOTS
REVIEW_STEPS = ("grouped", "roster", "brand", "master", "cross_list", "language", "calendar", "olt")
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
        if disposable(a) and (created(a) <= cutoff or remaining > CLEANUP_TARGET):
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
    # The primary visual producer is serialized across branches/runs; reserve
    # 5 MB below the 500 MB ceiling plus 1 MB for metadata/packing overhead.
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


def verify_source(entries, files):
    for name, path in files.items():
        with path.open("rb") as stream:
            if hash_stream(stream) != entries[name]:
                raise ValueError("Evidence changed after manifest generation")


def success_report(source, manifest):
    entries, files = exact_manifest(source, manifest)
    verify_source(entries, files)
    expected = {(name, width, theme) for name in ("customers", "billing", "monitoring")
                for width in (1536, 1440, 390, 360) for theme in ("light", "dark")}
    if not all(f"{EVIDENCE_DIR}/{name}-{width}-{theme}.png" in entries for name, width, theme in expected):
        raise ValueError("Missing required viewport evidence")
    metrics = json.loads(files[REVIEW_METRICS].read_text(encoding="utf-8"))
    captures = {(row.get("name"), row.get("width"), row.get("theme")) for row in metrics["captures"]}
    if metrics["failures"] != [] or not expected.issubset(captures):
        raise ValueError("Incomplete or failed viewport outcome report")
    if BACKUP_REVIEW_METRICS not in entries or not all(name in entries for name in BACKUP_REVIEW_SHOTS):
        raise ValueError("Missing required backup preview evidence")
    backup = json.loads(files[BACKUP_REVIEW_METRICS].read_text(encoding="utf-8"))
    backup_captures = backup.get("captures", [])
    observed = {(row.get("name"), row.get("width"), row.get("theme"), row.get("language"))
                for row in backup_captures}
    if (backup.get("failures") != [] or observed != BACKUP_REVIEW_VARIANTS
            or len(backup_captures) != len(BACKUP_REVIEW_VARIANTS)
            or any(row.get("status") != "pass" or row.get("ownerOnly") is not True
                   or row.get("holdDenied") is not True or row.get("previewNoApi") is not True
                   or row.get("screenshot") != f"backup-review-{row.get('name')}.png" for row in backup_captures)):
        raise ValueError("Incomplete or failed backup preview outcome report")
    if NAV_REVIEW_METRICS not in entries or not all(name in entries for name in NAV_REVIEW_SHOTS):
        raise ValueError("Missing required navigation evidence")
    nav = json.loads(files[NAV_REVIEW_METRICS].read_text(encoding="utf-8"))
    nav_captures = nav.get("captures", [])
    if (nav.get("failures") != [] or nav.get("saveDataDenied") is not True
            or {(row.get("name"),row.get("width"),row.get("theme")) for row in nav_captures} != NAV_REVIEW_VARIANTS
            or len(nav_captures) != len(NAV_REVIEW_VARIANTS)
            or any(row.get("status") != "pass" or row.get("codeOnly") is not True
                   or row.get("freshClick") is not True or row.get("deduplicated") is not True
                   or row.get("hiddenDenied") is not True
                   or row.get("screenshot") != f"navigation-review-{row.get('name')}.png" for row in nav_captures)):
        raise ValueError("Incomplete or failed navigation outcome report")
    if QUICK_SETUP_METRICS not in entries or not all(name in entries for name in QUICK_SETUP_SHOTS):
        raise ValueError("Missing required Quick Setup evidence")
    wizard = json.loads(files[QUICK_SETUP_METRICS].read_text(encoding="utf-8"))
    wizard_captures = wizard.get("captures", [])
    if (wizard.get("failures") != []
            or {(row.get("width"),row.get("theme"),row.get("language")) for row in wizard_captures} != QUICK_SETUP_VARIANTS
            or len(wizard_captures) != len(QUICK_SETUP_VARIANTS)
            or any(row.get("status") != "pass" or row.get("routerProtected") is not True
                   or row.get("packageCreated") is not True or row.get("optionalSkipped") is not True
                   or row.get("screenshot") != f"quick-setup-{row.get('width')}-{row.get('theme')}.png" for row in wizard_captures)):
        raise ValueError("Incomplete or failed Quick Setup outcome report")
    for prefix, checks in MODULE_REVIEW_EVIDENCE:
        metrics_path = f"{EVIDENCE_DIR}/{prefix}-metrics.json"
        if metrics_path not in entries or not all(f"{EVIDENCE_DIR}/{prefix}-{name}.png" in entries
                                                 for name, _, _, _ in BACKUP_REVIEW_VARIANTS):
            raise ValueError("Missing required module review evidence")
        review = json.loads(files[metrics_path].read_text(encoding="utf-8"))
        rows = review.get("captures", [])
        observed = {(row.get("name"), row.get("width"), row.get("theme"), row.get("language"))
                    for row in rows}
        if (review.get("failures") != [] or observed != BACKUP_REVIEW_VARIANTS
                or len(rows) != len(BACKUP_REVIEW_VARIANTS)
                or any(row.get("status") != "pass" or row.get("externalCalls") != 0
                       or any(row.get(check) is not True for check in checks)
                       or row.get("screenshot") != f"{prefix}-{row.get('name')}.png" for row in rows)):
            raise ValueError("Incomplete or failed module review outcome report")
    outcomes = json.loads(os.environ["QA_STEP_OUTCOMES"])
    if set(outcomes) != set(REVIEW_STEPS) or any(value != "success" for value in outcomes.values()):
        raise ValueError("Not all required Browser steps passed")
    def git(*args):
        return subprocess.check_output(["git", *args], text=True).strip()
    tested, tree = git("rev-parse", "HEAD"), git("rev-parse", "HEAD^{tree}")
    if (os.environ["GITHUB_REPOSITORY"] != TARGET or tested != os.environ["GITHUB_SHA"]
            or not all(re.fullmatch(r"[a-f0-9]{40}", v) for v in (tested, tree))):
        raise ValueError("Review evidence checkout mismatch")
    run, attempt = int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_RUN_ATTEMPT"])
    if run <= 0 or attempt <= 0:
        raise ValueError("Invalid review evidence run identity")
    manifest_bytes = manifest.read_bytes()
    selected = (REVIEW_METRICS, BACKUP_REVIEW_METRICS, NAV_REVIEW_METRICS, QUICK_SETUP_METRICS, *MODULE_REVIEW_METRICS, *REVIEW_SHOTS)
    metadata = {"kind": "compact_success_report_not_full_archive", "repository": TARGET,
                "tested_commit": tested, "tree": tree, "run_id": run, "attempt": attempt,
                "step_outcomes": outcomes, "source_files_verified": len(entries),
                "full_inventory_sha256": hashlib.sha256(manifest_bytes).hexdigest(),
                "retained_source_files": list(selected)}
    report_bytes = (json.dumps(metadata, sort_keys=True, indent=2) + "\n").encode()
    return entries, files, manifest_bytes, selected, report_bytes


def verify_compact(archive, source, manifest):
    entries, _, manifest_bytes, selected, report_bytes = success_report(source, manifest)
    with zipfile.ZipFile(archive) as z:
        names = z.namelist()
        expected = set(selected) | {EVIDENCE_MANIFEST, REVIEW_META}
        if len(names) != len(expected) or set(names) != expected:
            raise ValueError("Compact report inventory mismatch")
        if z.read(EVIDENCE_MANIFEST) != manifest_bytes or z.read(REVIEW_META) != report_bytes:
            raise ValueError("Compact report identity or full inventory changed")
        for name in selected:
            with z.open(name) as member:
                if hash_stream(member) != entries[name]:
                    raise ValueError("Compact source evidence hash mismatch")


def compact_archive(source, manifest):
    entries, files, manifest_bytes, selected, report_bytes = success_report(source, manifest)
    dest = pathlib.Path(COMPACT_ARCHIVE)
    if dest.is_symlink():
        raise ValueError("Unsafe compact evidence archive destination")
    with tempfile.NamedTemporaryFile(dir=dest.parent, prefix="review-", suffix=".zip", delete=False) as temp:
        tmp = pathlib.Path(temp.name)
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for name in sorted(set(selected) | {EVIDENCE_MANIFEST, REVIEW_META}):
                if name == EVIDENCE_MANIFEST:
                    data = manifest_bytes
                elif name == REVIEW_META:
                    data = report_bytes
                else:
                    data = files[name].read_bytes()
                    if hashlib.sha256(data).hexdigest() != entries[name]:
                        raise ValueError("Evidence changed after verification")
                info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        verify_compact(tmp, source, manifest)
        if tmp.stat().st_size > REPORT_CAP:
            raise ValueError("Necessary compact review exceeds report budget")
        tmp.replace(dest)
        report(f"Compact success report verified: all {len(entries)} source hashes, {len(selected)} retained files; {dest.stat().st_size} bytes (not full archive)")
        return str(dest), dest.stat().st_size, False
    finally:
        tmp.unlink(missing_ok=True)


def prepare_visual(failed):
    source, manifest = evidence_paths()
    return complete_archive(source, manifest) if failed else compact_archive(source, manifest)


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


def reconcile_visual(name, full=True):
    if os.environ["GITHUB_REPOSITORY"] != TARGET:
        raise ValueError("Wrong artifact repository")
    run = int(os.environ["GITHUB_RUN_ID"])
    attempt = int(os.environ["GITHUB_RUN_ATTEMPT"])
    expected = f"client-roster-visual-review-{run}-{attempt}"
    if run <= 0 or attempt <= 0 or name != expected:
        raise ValueError("Unexpected run/attempt evidence artifact")
    source, manifest = evidence_paths()
    archive = pathlib.Path(COMPLETE_ARCHIVE if full else COMPACT_ARCHIVE)
    if not archive.is_file() or archive.is_symlink():
        raise ValueError("Missing or unsafe verified evidence archive")
    if full:
        entries, files = exact_manifest(source, manifest)
        verify_source(entries, files)
        verify_archive(archive, entries, manifest.read_bytes())
    else:
        verify_compact(archive, source, manifest)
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
    report("Ambiguous upload reconciled: exact accepted artifact and verified ZIP digest")
    return True


def main(argv=None):
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="mode", required=True)
    c = sub.add_parser("cleanup")
    c.add_argument("--dry-run", action="store_true")
    g = sub.add_parser("guard")
    g.add_argument("--reserve", type=int, required=True)
    v = sub.add_parser("visual")
    v.add_argument("--failed", choices=("true", "false"), required=True)
    r = sub.add_parser("reconcile")
    r.add_argument("--name", required=True)
    r.add_argument("--full", choices=("true", "false"), required=True)
    args = p.parse_args(argv)
    if args.mode == "reconcile":
        try:
            accepted = reconcile_visual(args.name, args.full == "true")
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
        path, proposed, full = prepare_visual(args.failed == "true")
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
