import json
import os
import pathlib
import re
import sys
import tempfile
import urllib.request
import urllib.error

LIMIT = 7_000_000_000
MAX_ENTRY = 600_000_000
TARGET = "josimbd/isp-erp1"


class CacheInventoryError(Exception):
    def __init__(self, endpoint, status):
        self.endpoint = endpoint
        self.status = status


def unavailable(error):
    if isinstance(error, CacheInventoryError):
        print(f"Cache quota read unavailable: {error.endpoint} ({error.status})")
    else:
        print(f"Cache quota read unavailable ({type(error).__name__})")



def size_under(path):
    total = 0
    if path.is_dir():
        for p in path.rglob("*"):
            if p.is_symlink():
                raise ValueError("Cache may not contain symlinks")
            if p.is_file():
                total += p.stat().st_size
                if total > MAX_ENTRY:
                    break
    return total


def within_budget(existing, entry=MAX_ENTRY):
    return 0 <= existing and 0 <= entry <= MAX_ENTRY and existing + entry < LIMIT


def usage():
    if os.environ["GITHUB_REPOSITORY"] != TARGET:
        raise ValueError("Wrong cache repository")
    def get(endpoint):
        req = urllib.request.Request(
            f"https://api.github.com/repos/{TARGET}/actions/cache/{endpoint}",
            headers={"Accept": "application/vnd.github+json",
                     "Authorization": "Bearer " + os.environ["GH_TOKEN"],
                     "X-GitHub-Api-Version": "2022-11-28"},
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            raise CacheInventoryError(endpoint, f"HTTP {error.code}") from None
        except (OSError, ValueError) as error:
            raise CacheInventoryError(endpoint, type(error).__name__) from None
    limit = get("storage-limit")["max_cache_size_gb"]
    if type(limit) is not int or not 0 < limit <= 10:
        raise CacheInventoryError("storage-limit", "UnverifiedLimit")
    used = get("usage")["active_caches_size_in_bytes"]
    if type(used) is not int or used < 0:
        raise CacheInventoryError("usage", "InvalidUsage")
    return used


def outputs(allowed, path=None):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        f.write("allow=" + str(allowed).lower() + "\n")
        if path:
            f.write(f"path={path}\n")


def main():
    mode = sys.argv[1]
    parent = pathlib.Path(os.environ["RUNNER_TEMP"]).resolve()
    existing = os.environ.get("npm_config_cache")
    if mode == "restore":
        root = pathlib.Path(existing).resolve() if existing else None
        if root is None or not root.is_relative_to(parent):
            root = pathlib.Path(tempfile.mkdtemp(prefix="erp-npm-", dir=parent))
        root.mkdir(parents=True, exist_ok=True)
        with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as f:
            f.write("npm_config_cache=" + str(root) + "\n")
        path = root / "_cacache"
        try:
            allowed = within_budget(usage())
        except Exception as error:
            unavailable(error)
            allowed = False
        outputs(allowed, path)
        print("npm content cache restoration " + ("eligible" if allowed else "skipped; quota unavailable or high"))
    elif mode == "save":
        path = pathlib.Path(os.environ["CACHE_PATH"]).resolve()
        if not path.is_relative_to(parent) or path.name != "_cacache":
            raise ValueError("Invalid npm content cache path")
        try:
            n = size_under(path)
            allowed = n > 0 and within_budget(usage(), n)
        except Exception as error:
            unavailable(error)
            allowed = False
        outputs(allowed, path)
        print("npm content cache save " + ("eligible" if allowed else "skipped; quota unavailable or high"))
    elif mode == "visual":
        try:
            source = os.environ.get("ERP_BROWSER_EVIDENCE_DIR", "artifacts/client-roster")
            manifest = os.environ.get("ERP_BROWSER_EVIDENCE_MANIFEST", "artifacts/client-roster-sha256.txt")
            if source != "artifacts/client-roster" or manifest != "artifacts/client-roster-sha256.txt":
                raise ValueError("Noncanonical evidence path")
            n = size_under(pathlib.Path(source)) + pathlib.Path(manifest).stat().st_size
            allowed = n > 0 and within_budget(usage(), n)
        except Exception as error:
            unavailable(error)
            allowed = False
        outputs(allowed)
        print("Visual evidence cache " + ("eligible" if allowed else "skipped; quota unavailable or high"))
    else:
        raise ValueError("Unknown cache mode")


if __name__ == "__main__":
    main()
