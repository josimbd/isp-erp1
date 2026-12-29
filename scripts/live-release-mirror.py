#!/usr/bin/env python3
"""One-way source-tree mirror. No publishing, migrations or remote secret writes."""
import argparse
import base64
import json
import os
import re
import secrets
import subprocess
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

SOURCE = "josimbd/isp-erp1"
SOURCE_ID = 1507480534
TARGET = "jupiteronlinebd-oss/isp-erp"
TARGET_ID = 1431270342
PRIMARY = "4cef4754dcb4078128b3ce8bc10269a8"
COMMERCIAL = "7564efd340db04b8e054b011ea793d9c"
PRIMARY_TAG = "30128756f739447b802ec09b407c2ae5"
PRIMARY_WORKER = "isp-erp"
BASE_SOURCE = "865ff0b9385b5587eef2d1540155240474790626"
BASE_TARGET = "668f2cd25ab699d7bab0227df0510dfec5be7d83"
BASE_TREE = "c72977f0b36918f2fc1d44eb213dc044829e5c3c"
MARKER = "ERP verified live source "
SHA = re.compile(r"[0-9a-f]{40}")
TAG = re.compile(r"[0-9a-f]{32}")
UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
MAX_RESPONSE = 4 * 1024 * 1024


class Blocked(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Blocked(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    opener = urllib.request.build_opener(NoRedirect())
    try:
        response = opener.open(req, timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    except (OSError, urllib.error.URLError):
        raise Blocked("Read-only verification request unavailable") from None
    with response:
        data = response.read(MAX_RESPONSE + 1)
        require(len(data) <= MAX_RESPONSE, "Verification response exceeds size limit")
        return response.code, response.headers, data


def github(path, token):
    status, _, data = request("https://api.github.com" + path, {
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    })
    require(status == 200, "Target repository read permission or API response failed")
    try:
        return json.loads(data)
    except ValueError:
        raise Blocked("Target repository response is not JSON") from None


def cloudflare(path, token, *, no_build=False):
    status, _, data = request("https://api.cloudflare.com/client/v4" + path, {
        "Authorization": "Bearer " + token,
        "Accept": "application/json",
    })
    try:
        envelope = json.loads(data)
    except ValueError:
        raise Blocked("Cloudflare response is not JSON") from None
    require(isinstance(envelope, dict), "Cloudflare response is not an object")
    if no_build and status == 404:
        require([e.get("code") for e in envelope.get("errors", [])] == [12040],
                "Cloudflare build configuration absence not established")
        return None, {}
    require(status == 200 and envelope.get("success") is True, "Cloudflare read verification failed")
    require("result" in envelope, "Cloudflare result absent")
    return envelope["result"], envelope.get("result_info") or {}


def exact_repository(config, repo, repo_id):
    require(isinstance(config, dict), "Repository source missing")
    owner, name = repo.split("/")
    return (str(config.get("repo_id")) == str(repo_id)
            and config.get("provider_account_name") == owner
            and config.get("repo_name") == name
            and config.get("provider_type") == "github")


def references_target(config):
    if not config:
        return False
    return (str(config.get("repo_id")) == str(TARGET_ID)
            or (config.get("provider_account_name", config.get("owner", "")).lower() == TARGET.split("/")[0]
                and config.get("repo_name", "").lower() == TARGET.split("/")[1]))


def verify_target_interlocks(gh):
    target = gh("/repos/" + TARGET)
    require(target.get("id") == TARGET_ID and target.get("full_name") == TARGET
            and target.get("default_branch") == "main", "Unexpected mirror destination")
    require(gh("/repos/" + TARGET + "/actions/permissions").get("enabled") is False,
            "Disable all Actions on the old ERP repository before enabling mirror")
    # The target PAT has Administration: read only. A custom push webhook must
    # not call another publisher on mirroring. GitHub App triggers are checked
    # separately via Cloudflare below.
    hooks = gh("/repos/" + TARGET + "/hooks?per_page=100")
    require(isinstance(hooks, list) and len(hooks) < 100, "Target webhook inventory unavailable or incomplete")
    require(not any(h.get("active") is not False and
                    (not isinstance(h.get("events"), list)
                     or any(e in ("push", "*") for e in h["events"])) for h in hooks),
            "Old repository has an active push webhook; review and disable it first")


def verify_build_interlocks(cf):
    primary_path = f"/accounts/{PRIMARY}/builds/workers/{PRIMARY_TAG}"
    primary, _ = cf(primary_path)
    require(exact_repository(primary.get("git_repository"), SOURCE, SOURCE_ID)
            and primary["git_repository"].get("branch") == "main"
            and primary.get("auto_build_enabled") is False
            and primary.get("previews_enabled") is False
            and "wrangler versions upload" in primary.get("production_settings", {}).get("deploy_command", ""),
            "Primary Worker source or manual upload-only policy changed")
    for account in (PRIMARY, COMMERCIAL):
        root = f"/accounts/{account}"
        workers, info = cf(root + "/workers/scripts")
        require(isinstance(workers, list) and len(workers) < 100
                and info.get("total_pages", 1) == 1
                and info.get("total_count", len(workers)) == len(workers),
                "Worker inventory incomplete; mirror held")
        if account == PRIMARY:
            require(any(item.get("id") == PRIMARY_WORKER and item.get("tag") == PRIMARY_TAG
                        for item in workers), "Primary Worker missing from account inventory")
        for worker in workers:
            tag = worker.get("tag", "")
            require(isinstance(tag, str) and TAG.fullmatch(tag), "Worker inventory missing script tag")
            settings, _ = cf(root + "/builds/workers/" + tag, no_build=True)
            if settings and references_target(settings.get("git_repository")):
                require(settings.get("auto_build_enabled") is False and settings.get("previews_enabled") is False,
                        "Old ERP repository still has an automatic Cloudflare Worker build")
        # Pages has a separate source connection and separate production and preview settings.
        for page in range(1, 21):
            projects, info = cf(root + f"/pages/projects?per_page=10&page={page}")
            require(isinstance(projects, list) and isinstance(info.get("total_pages"), int)
                    and info.get("page") == page and info["total_pages"] <= 20,
                    "Pages inventory incomplete; mirror held")
            for project in projects:
                source = project.get("source") or {}
                config = source.get("config") or {}
                if source.get("type") == "github" and references_target(config):
                    require(config.get("deployments_enabled") is False
                            or (config.get("production_deployments_enabled") is False
                                and config.get("preview_deployment_setting") == "none"),
                            "Old ERP repository still has an automatic Cloudflare Pages build")
            if page >= info["total_pages"]:
                break


def live_release(cf):
    root = f"/accounts/{PRIMARY}/workers/scripts/{PRIMARY_WORKER}"
    deployment, _ = cf(root + "/deployments?per_page=1&page=1")
    rows = deployment.get("deployments", [])
    require(isinstance(rows, list) and len(rows) == 1, "Latest primary deployment unavailable")
    row = rows[0]
    versions = row.get("versions", [])
    require(len(versions) == 1 and versions[0].get("percentage") == 100,
            "Primary traffic is not a single 100% release")
    version_id = versions[0].get("version_id", "")
    deployment_id = row.get("id", "")
    require(UUID.fullmatch(version_id) and UUID.fullmatch(deployment_id), "Invalid deployment identity")
    version, _ = cf(root + "/versions/" + version_id)
    tag = version.get("annotations", {}).get("workers/tag", "")
    require(version.get("id") == version_id and isinstance(tag, str) and SHA.fullmatch(tag),
            "Primary deployment has no exact release tag")
    # Bypass edge caches without auth/private reads; unauthenticated API must deny.
    nonce = secrets.token_hex(12)
    status, headers, _ = request("https://erp.jupiterbd.net/api/dashboard?mirror_probe=" + nonce,
                                 {"Cache-Control": "no-cache, no-store"})
    require(status == 401 and headers.get_all("X-Jupiter-Release-SHA") == [tag],
            "Primary live route does not confirm the deployment tag")
    return deployment_id, version_id, tag


class Git:
    def __init__(self, directory):
        self.directory = directory

    def call(self, *args, input_text=None, token=None, identity=None, allow_fail=False):
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(self.directory),
               "LANG": "C", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
               "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_COUNT": "2",
               "GIT_CONFIG_KEY_0": "core.hooksPath", "GIT_CONFIG_VALUE_0": "/dev/null",
               "GIT_CONFIG_KEY_1": "credential.helper", "GIT_CONFIG_VALUE_1": ""}
        if token:
            basic = base64.b64encode(("x-access-token:" + token).encode()).decode()
            env.update({"GIT_CONFIG_COUNT": "3",
                        "GIT_CONFIG_KEY_2": "http.https://github.com/.extraHeader",
                        "GIT_CONFIG_VALUE_2": "AUTHORIZATION: basic " + basic})
        if identity:
            env.update(identity)
        try:
            p = subprocess.run(["git", "-C", str(self.directory), *args], input=input_text,
                               text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               env=env, timeout=120, check=False)
        except (OSError, subprocess.TimeoutExpired):
            raise Blocked("Git command unavailable") from None
        if allow_fail:
            return p.returncode == 0
        require(p.returncode == 0, "Git command failed: " + args[0])
        return p.stdout.strip()

    def rev(self, value):
        result = self.call("rev-parse", "--verify", value)
        require(SHA.fullmatch(result), "Git returned invalid object identity")
        return result

    def ancestor(self, old, new):
        return self.call("merge-base", "--is-ancestor", old, new, allow_fail=True)


def prior_source(git, target, source):
    require(git.ancestor(BASE_SOURCE, source), "Source no longer descends from reviewed cutover")
    require(git.rev(BASE_SOURCE + "^{tree}") == BASE_TREE, "Cutover source tree mismatch")
    if target == BASE_TARGET:
        require(git.rev(target + "^{tree}") == BASE_TREE, "Cutover target tree mismatch")
        return BASE_SOURCE
    message = git.call("show", "-s", "--format=%B", target)
    lines = message.splitlines()
    require(len(lines) == 3 and lines[0].startswith(MARKER)
            and lines[1] == "" and lines[2] == "[skip ci]", "Target has independent changes; no overwrite")
    previous = lines[0][len(MARKER):]
    require(SHA.fullmatch(previous) and git.ancestor(BASE_SOURCE, previous)
            and git.ancestor(previous, source), "Target mirror source not on current Main ancestry")
    require(git.rev(previous + "^{tree}") == git.rev(target + "^{tree}"),
            "Target tree diverged from previous recorded source")
    require(len(git.call("show", "-s", "--format=%P", target).split()) == 1,
            "Target mirror commit must have one old-repository parent")
    return previous


def mirror_commit(git, target, source):
    previous = prior_source(git, target, source)
    tree = git.rev(source + "^{tree}")
    if tree == git.rev(target + "^{tree}"):
        return None
    require(previous != source, "Target source marker mismatched")
    date = git.call("show", "-s", "--format=%cI", source)
    identity = {"GIT_AUTHOR_NAME": "ERP verified mirror",
                "GIT_AUTHOR_EMAIL": "erp-mirror@example.invalid",
                "GIT_COMMITTER_NAME": "ERP verified mirror",
                "GIT_COMMITTER_EMAIL": "erp-mirror@example.invalid",
                "GIT_AUTHOR_DATE": date, "GIT_COMMITTER_DATE": date}
    commit = git.call("commit-tree", tree, "-p", target,
                      input_text=MARKER + source + "\n\n[skip ci]\n", identity=identity)
    require(git.rev(commit + "^{tree}") == tree and git.call("show", "-s", "--format=%P", commit) == target,
            "Candidate is not an exact fast-forward source-tree mirror")
    return commit


def current_head(git, repo):
    row = git.call("ls-remote", "--exit-code", f"https://github.com/{repo}.git", "refs/heads/main")
    parts = row.split()
    require(len(parts) == 2 and parts[1] == "refs/heads/main" and SHA.fullmatch(parts[0]),
            "Remote Main identity unavailable")
    return parts[0]


def run(apply):
    require(os.environ.get("GITHUB_REPOSITORY") == SOURCE
            and os.environ.get("GITHUB_REPOSITORY_ID") == str(SOURCE_ID)
            and os.environ.get("ERP_MIRROR_SOURCE_PUBLIC") == "true"
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and os.environ.get("GITHUB_REF_PROTECTED") == "true"
            and os.environ.get("GITHUB_EVENT_NAME") in ("schedule", "workflow_dispatch"),
            "Mirror runs only on the public, protected source Main")
    require(os.environ.get("ERP_LIVE_MIRROR_ENABLED") == "true", "Mirror is disabled")
    target_token = os.environ.get("ERP_MIRROR_TARGET_TOKEN", "")
    cf_token = os.environ.get("ERP_MIRROR_CF_READ_TOKEN", "")
    require(target_token and cf_token and target_token != cf_token,
            "Required distinct isolated mirror credentials not configured")
    gh = lambda path: github(path, target_token)
    cf = lambda path, **kwargs: cloudflare(path, cf_token, **kwargs)
    with tempfile.TemporaryDirectory(prefix="erp-live-mirror-") as scratch:
        git = Git(Path(scratch))
        git.call("init", "--bare", "-q")
        source = current_head(git, SOURCE)
        require(source == os.environ.get("GITHUB_SHA"), "Main advanced since workflow started")
        target = current_head(git, TARGET)
        git.call("fetch", "--no-tags", "--no-recurse-submodules", f"https://github.com/{SOURCE}.git",
                 "refs/heads/main:refs/source/main")
        git.call("fetch", "--no-tags", "--no-recurse-submodules", f"https://github.com/{TARGET}.git",
                 "refs/heads/main:refs/target/main")
        require(git.rev("refs/source/main") == source and git.rev("refs/target/main") == target,
                "A remote changed during fetch")
        candidate = mirror_commit(git, target, source)
        if candidate is None:
            print("No source-tree change to mirror")
            return
        # No-op rather than mirroring a pending, merged-but-not-live release.
        initial_live = live_release(cf)
        if initial_live[2] != source:
            print("Current Main is not the verified live release; no mirror push")
            return
        verify_target_interlocks(gh)
        verify_build_interlocks(cf)
        if not apply:
            print("Verified eligible mirror candidate; dry run, no push")
            return
        require(current_head(git, SOURCE) == source and current_head(git, TARGET) == target,
                "A remote changed before mirror")
        require(live_release(cf) == initial_live, "Primary deployment changed before mirror")
        # Recheck the target Actions gate just before the only write.
        verify_target_interlocks(gh)
        # Never force, mirror tags, rewrite refs or execute destination code.
        git.call("push", f"https://github.com/{TARGET}.git",
                 candidate + ":refs/heads/main", token=target_token)
        require(current_head(git, TARGET) == candidate, "Mirror push readback not confirmed")
        print("Verified old Main exact source-tree sync: " + source + " " + candidate)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Perform the guarded Main-only mirror push")
    args = parser.parse_args()
    try:
        run(args.apply)
        return 0
    except Blocked as error:
        print("MIRROR HOLD: " + str(error))
        return 1
    except (ValueError, KeyError, TypeError, AttributeError):
        print("MIRROR HOLD: Unexpected verification response; no retry")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
