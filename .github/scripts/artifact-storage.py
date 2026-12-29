import argparse
import datetime as dt
import json
import os
import pathlib
import re
import shutil
import sys
import urllib.error
import urllib.request

CAP = 400_000_000
ADMISSION_CAP = 380_000_000
REPORT_CAP = 5_000_000
TARGET = "josimbd/isp-erp1"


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
    with urllib.request.urlopen(req, timeout=30) as response:
        if method == "DELETE":
            if response.status != 204:
                raise RuntimeError("Unexpected deletion response")
            return None
        return json.load(response)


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


def prepare_visual(cache_ok, failed):
    source = pathlib.Path("artifacts/client-roster")
    manifest = pathlib.Path("artifacts/client-roster-sha256.txt")
    if not source.is_dir() or not manifest.is_file():
        raise ValueError("Missing synthetic evidence")
    if not cache_ok:
        return ("artifacts/client-roster/\nartifacts/client-roster-sha256.txt",
                sum(p.stat().st_size for p in source.rglob("*") if p.is_file()) + manifest.stat().st_size, True)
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
    args = p.parse_args(argv)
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
