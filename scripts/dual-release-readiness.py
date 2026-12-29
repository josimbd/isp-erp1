#!/usr/bin/env python3
"""Read-only dual-release orchestrator. No publisher or DDL implementation."""
import hashlib
import importlib.util
import json
import os
import re
import tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("mirror", Path(__file__).with_name("live-release-mirror.py"))
mirror = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mirror)
require = mirror.require
Blocked = mirror.Blocked
COMMERCIAL_WORKER = "joslink-commercial-erp"
STAGING_VERSION = "cdda8f46-e0d3-420f-8072-ff9e6a55d28b"
COMMERCIAL_DB = "0e9e5cb0-2866-475b-b33c-8650f55ba8e3"
COMMERCIAL_KV = "0c66a60f89894d00bf6f3e2641f203bb"
BUCKETS = {"CUSTOMER_DOCUMENTS": "joslink-commercial-documents", "BRAND_ASSETS": "joslink-commercial-branding",
           "BACKUPS": "joslink-commercial-backups", "MOBILE_APP_DOWNLOADS": "joslink-commercial-mobile"}
CHECKS = {
    "build": (".github/workflows/validate.yml", {
        "build": {"Verify TypeScript as part of ERP Build", "Build application",
                  "Verify built Worker login and navigation behavior"}}),
    "preflight": (".github/workflows/preflight-check.yml", {
        "ERP preflight": {"Run isolated checks"}}),
    "full": (".github/workflows/fast-erp-checks.yml", {
        "client-roster-browser": {"Render actual Client and Billing pages at desktop and phone widths",
                                  "Render actual four-list Billing-reference matrix at 8 widths in both themes"},
        "security-and-billing": {"Typecheck the complete web ERP without a Cloudflare Build",
                                 "Client billing dates, scheduler and additive migration"},
        "network-and-mobile": {"Isolated ISP business identity regression", "Mobile authenticated optional dashboard data"},
        "dashboard-and-billing-regressions": {"Dashboard and root loader Branch POP isolation",
                                             "Billing list Branch POP read scope"}}),
}


def approval(raw, digest):
    require(isinstance(raw, str) and len(raw) <= 16_384 and re.fullmatch(r"[0-9a-f]{64}", digest or "")
            and hashlib.sha256(raw.encode()).hexdigest() == digest, "Protected manifest digest does not match")
    data = json.loads(raw)
    require(set(data) == {"source", "tree", "primary_deployment", "primary_version", "mirror",
                          "commercial_account", "commercial_worker", "commercial_predecessor", "ci"},
            "Approval manifest has unsupported fields")
    for name in ("source", "tree", "mirror"):
        require(isinstance(data[name], str) and mirror.SHA.fullmatch(data[name]), "Invalid pinned source identity")
    for name in ("primary_deployment", "primary_version", "commercial_predecessor"):
        require(isinstance(data[name], str) and mirror.UUID.fullmatch(data[name]), "Invalid pinned deployment identity")
    require(data["commercial_account"] == mirror.COMMERCIAL and data["commercial_worker"] == COMMERCIAL_WORKER,
            "Manifest commercial destination is not the isolated worker")
    require(set(data["ci"]) == set(CHECKS)
            and all(type(v) is int and 0 < v < 10**16 for v in data["ci"].values())
            and len(set(data["ci"].values())) == len(CHECKS), "Exact full QA run identities missing")
    return data


def verify_ci(gh, plan):
    for key, (path, expected) in CHECKS.items():
        run_id = plan["ci"][key]
        root = "/repos/" + mirror.SOURCE + "/actions/runs/" + str(run_id)
        run = gh(root)
        require(run.get("id") == run_id and run.get("path") == path
                and run.get("repository", {}).get("id") == mirror.SOURCE_ID
                and run.get("head_repository", {}).get("id") == mirror.SOURCE_ID
                and run.get("head_sha") == plan["source"] and run.get("head_branch") == "main"
                and run.get("event") == "workflow_dispatch" and run.get("status") == "completed"
                and run.get("conclusion") == "success" and type(run.get("run_attempt")) is int,
                "Exact Main manual QA run is not successful")
        jobs = gh(root + "/attempts/" + str(run["run_attempt"]) + "/jobs?per_page=100")
        rows = jobs.get("jobs", [])
        require(isinstance(rows, list) and len(rows) == jobs.get("total_count") and len(rows) < 100,
                "QA job inventory incomplete")
        for name, steps in expected.items():
            matches = [job for job in rows if job.get("name") == name]
            require(len(matches) == 1 and matches[0].get("head_sha") == plan["source"]
                    and matches[0].get("status") == "completed" and matches[0].get("conclusion") == "success",
                    "Mandatory full QA job not successful: " + name)
            valid_steps = {s.get("name") for s in matches[0].get("steps", [])
                           if s.get("status") == "completed" and s.get("conclusion") == "success"}
            require(steps <= valid_steps, "Mandatory QA evidence step not successful: " + name)


def verify_source(plan):
    with tempfile.TemporaryDirectory(prefix="erp-dual-readiness-") as tmp:
        git = mirror.Git(Path(tmp))
        git.call("init", "--bare", "-q")
        for repo, ref in ((mirror.SOURCE, "source"), (mirror.TARGET, "target")):
            git.call("fetch", "--no-tags", "--no-recurse-submodules", f"https://github.com/{repo}.git",
                     f"refs/heads/main:refs/{ref}/main")
        source, target = git.rev("refs/source/main"), git.rev("refs/target/main")
        require(source == plan["source"] == mirror.current_head(git, mirror.SOURCE)
                and target == plan["mirror"] == mirror.current_head(git, mirror.TARGET),
                "Source or mirror moved after approval")
        require(git.rev(source + "^{tree}") == plan["tree"] == git.rev(target + "^{tree}"),
                "Mirror tree readback differs from approved source")
        require(mirror.prior_source(git, target, source) == source,
                "Old Main is not a verified mirror of this exact source")


def verify_staging(cf, plan):
    root = f"/accounts/{mirror.COMMERCIAL}/workers/scripts/{COMMERCIAL_WORKER}"
    data, _ = cf(root + "/deployments?per_page=1&page=1")
    rows = data.get("deployments", [])
    require(len(rows) == 1 and len(rows[0].get("versions", [])) == 1
            and rows[0]["versions"][0].get("percentage") == 100
            and rows[0]["versions"][0].get("version_id") == plan["commercial_predecessor"] == STAGING_VERSION,
            "Commercial Worker predecessor changed; independent qualification required")
    version, _ = cf(root + "/versions/" + STAGING_VERSION)
    require(version.get("id") == STAGING_VERSION, "Commercial version identity unavailable")
    db, _ = cf(f"/accounts/{mirror.COMMERCIAL}/d1/database/{COMMERCIAL_DB}")
    require(db.get("uuid") == COMMERCIAL_DB and db.get("name") == "joslink-commercial-db",
            "Isolated commercial D1 identity changed")
    kv, _ = cf(f"/accounts/{mirror.COMMERCIAL}/storage/kv/namespaces")
    require(any(ns.get("id") == COMMERCIAL_KV for ns in kv), "Commercial KV identity missing")
    for name in BUCKETS.values():
        bucket, _ = cf(f"/accounts/{mirror.COMMERCIAL}/r2/buckets/{name}")
        require(bucket.get("name") == name, "Isolated R2 bucket identity missing")
    enabled, _ = cf(root + "/subdomain")
    require(enabled.get("enabled") is False and enabled.get("previews_enabled") is False,
            "Commercial readiness Worker unexpectedly exposed")
    print("Verified isolated staging identities. This is not ERP feature qualification.")


def run():
    require(os.environ.get("GITHUB_REPOSITORY") == mirror.SOURCE
            and os.environ.get("GITHUB_REPOSITORY_ID") == str(mirror.SOURCE_ID)
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and os.environ.get("GITHUB_REF_PROTECTED") == "true"
            and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and os.environ.get("ERP_DUAL_REVIEW_ENABLED") == "true",
            "Dual release readiness is disabled or not owner-protected manual Main")
    plan = approval(os.environ.get("ERP_DUAL_APPROVAL_JSON", ""), os.environ.get("ERP_DUAL_APPROVAL_SHA256", ""))
    require(plan["source"] == os.environ.get("GITHUB_SHA"), "Approved release differs from workflow revision")
    primary = os.environ.get("ERP_DUAL_PRIMARY_READ", "")
    commercial = os.environ.get("ERP_DUAL_COMMERCIAL_READ", "")
    old = os.environ.get("ERP_DUAL_OLD_REPO_READ", "")
    actions = os.environ.get("ERP_DUAL_CI_READ", "")
    require(all((primary, commercial, old, actions)) and len({primary, commercial, old, actions}) == 4,
            "Distinct, isolated read-only credentials required")
    def cf(path, **kwargs):
        if path.startswith(f"/accounts/{mirror.PRIMARY}/"):
            return mirror.cloudflare(path, primary, **kwargs)
        if path.startswith(f"/accounts/{mirror.COMMERCIAL}/"):
            return mirror.cloudflare(path, commercial, **kwargs)
        raise Blocked("Unexpected account path")
    verify_ci(lambda path: mirror.github(path, actions), plan)
    verify_source(plan)
    require(mirror.live_release(cf) == (plan["primary_deployment"], plan["primary_version"], plan["source"]),
            "Primary deployment and live route do not match approval")
    mirror.verify_target_interlocks(lambda path: mirror.github(path, old))
    mirror.verify_build_interlocks(cf)
    verify_staging(cf, plan)
    # No qualified commercial source, schema runner, migration/restore evidence
    # or tenant-isolation adapter exists. No environment variable can bypass this.
    raise Blocked("Commercial source, deployment config, isolation, migration rehearsal and recovery not qualified; no publish")


def main():
    try:
        run()
    except Blocked as error:
        print("DUAL HOLD: " + str(error))
        return 1
    except (ValueError, KeyError, TypeError, AttributeError):
        print("DUAL HOLD: Invalid verification response; no publish")
        return 1
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
