import datetime as dt
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request

REPO = "josimbd/isp-erp1"
PROOF_JOB = "Record full PR QA tree proof"
MARKER = "ERP_QA_TREE_PROOF "
FULL_JOBS = {
    "ERP preflight",
    "smart / full / dashboard-and-billing-regressions",
    "smart / full / security-and-billing",
    "smart / full / client-roster-browser",
    "smart / full / network-and-mobile",
}
AGE_LIMIT = dt.timedelta(days=7)


def sha(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{40}", value):
        raise ValueError("Invalid Git identity")
    return value


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def revision():
    head = sha(git("rev-parse", "HEAD"))
    if head != sha(os.environ["GITHUB_SHA"]):
        raise ValueError("Checkout differs from event revision")
    parents = git("show", "-s", "--format=%P", head).split()
    if len(parents) != 2:
        raise ValueError("Only a two-parent merge may reuse proof")
    return head, sha(git("rev-parse", "HEAD^{tree}")), list(map(sha, parents))


def app_only(base, head):
    paths = git("diff", "--name-only", "--no-renames", "-z", base, head, "--").split("\0")
    paths = [p for p in paths if p]
    eligible = bool(paths) and all(
        p.startswith(("app/", "workers/", "public/"))
        and not re.search(r"(^|/)(migrations?|tests?|fixtures?|test[^/]*|schema|schemas)/|\.(sql|jsonc?|ya?ml|toml|lock)$|(?:^|[./-])(?:test|spec|schema|migration)(?:[./-]|$)", p, re.I)
        for p in paths
    )
    if not eligible:
        return False
    diff = git("diff", "--unified=3", "--no-renames", base, head, "--", "app/", "workers/")
    sql_context = "\n".join(line[1:] for line in diff.splitlines() if line.startswith(("+", "-", " ")))
    # Embedded D1 DDL is a schema change even when the file extension is TypeScript.
    return not re.search(r"\b(?:CREATE|ALTER|DROP)\s+(?:VIRTUAL\s+|UNIQUE\s+|TEMP(?:ORARY)?\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b|\bPRAGMA\s+|\b(?:migrate|migration|schema_version)\b", sql_context, re.I)


class NoTokenRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, url):
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme != "https" or parsed.username or parsed.password:
            raise ValueError("Unsafe log redirect")
        redirected = super().redirect_request(req, fp, code, msg, headers, url)
        if redirected and parsed.hostname != "api.github.com":
            redirected.remove_header("Authorization")
        return redirected


def request(path, raw=False):
    if os.environ["GITHUB_REPOSITORY"] != REPO or not path.startswith("/"):
        raise ValueError("Wrong repository scope")
    req = urllib.request.Request(
        "https://api.github.com/repos/" + REPO + path,
        headers={"Accept": "application/vnd.github+json",
                 "Authorization": "Bearer " + os.environ["GH_TOKEN"],
                 "X-GitHub-Api-Version": "2022-11-28"},
    )
    with urllib.request.build_opener(NoTokenRedirect).open(req, timeout=15) as res:
        data = res.read(2_000_001)
        if len(data) > 2_000_000:
            raise ValueError("Response too large")
        return data.decode() if raw else json.loads(data)


def fresh(run, now):
    stamp = dt.datetime.fromisoformat(run["updated_at"].replace("Z", "+00:00"))
    return dt.timedelta(0) <= now - stamp <= AGE_LIMIT


def run_matches(run, head, number, now):
    return (run.get("event") == "pull_request" and run.get("status") == "completed"
            and run.get("conclusion") == "success" and run.get("head_sha") == head
            and run.get("repository", {}).get("full_name") == REPO
            and run.get("head_repository", {}).get("full_name") == REPO
            and any(p.get("number") == number for p in run.get("pull_requests", []))
            and fresh(run, now))


def jobs_for(run, get):
    attempt = int(run["run_attempt"])
    data = get(f"/actions/runs/{int(run['id'])}/attempts/{attempt}/jobs?per_page=100")
    jobs = data["jobs"]
    if len(jobs) != data["total_count"]:
        raise ValueError("Incomplete job inventory")
    return jobs


def passed(jobs, name):
    selected = [j for j in jobs if j["name"] == name]
    return len(selected) == 1 and selected[0].get("status") == "completed" and selected[0].get("conclusion") == "success"


def proof_from_log(log):
    found = []
    for line in log.splitlines():
        if MARKER not in line:
            continue
        value = line.split(MARKER, 1)[1].strip()
        if value.startswith("{") and value.endswith("}"):
            found.append(json.loads(value))
    if len(found) != 1:
        raise ValueError("Missing or ambiguous QA proof")
    return found[0]


def verify(get, main, tree, parents, now):
    base, head = parents
    prs = get(f"/commits/{main}/pulls?per_page=100")
    matches = [p for p in prs if p.get("merged_at") and p.get("merge_commit_sha") == main
               and p.get("base", {}).get("ref") == "main"
               and p.get("base", {}).get("repo", {}).get("full_name") == REPO
               and p.get("head", {}).get("sha") == head
               and p.get("head", {}).get("repo", {}).get("full_name") == REPO]
    if len(matches) != 1:
        return None
    number = matches[0]["number"]
    query = urllib.parse.urlencode({"event": "pull_request", "head_sha": head, "status": "success", "per_page": 100})
    builds = get("/actions/workflows/validate.yml/runs?" + query)["workflow_runs"]
    if not any(run_matches(r, head, number, now) and passed(jobs_for(r, get), "build") for r in builds):
        return None
    runs = get("/actions/workflows/preflight-check.yml/runs?" + query)["workflow_runs"]
    for run in runs:
        if not run_matches(run, head, number, now):
            continue
        jobs = jobs_for(run, get)
        if not all(passed(jobs, n) for n in FULL_JOBS | {PROOF_JOB}):
            continue
        selected = [j for j in jobs if j["name"].startswith("smart / selected")]
        if not selected or any(j.get("conclusion") != "success" or j.get("status") != "completed" for j in selected):
            continue
        job = next(j for j in jobs if j["name"] == PROOF_JOB)
        proof = proof_from_log(get(f"/actions/jobs/{int(job['id'])}/logs", raw=True))
        expected = {"repo": REPO, "pr": number, "head": head, "base": base, "tree": tree,
                    "run": int(run["id"]), "attempt": int(run["run_attempt"])}
        if any(proof.get(k) != v for k, v in expected.items()):
            continue
        # The recorded synthetic merge commit must also independently resolve to the same tree and parents.
        tested = sha(proof.get("tested"))
        commit = get(f"/git/commits/{tested}")
        if commit.get("sha") != tested or commit.get("tree", {}).get("sha") != tree:
            continue
        if [p["sha"] for p in commit.get("parents", [])] != parents:
            continue
        return int(run["id"])
    return None


def output_reuse(value):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        f.write("reuse=" + str(value).lower() + "\n")


def prove_identity(event, tested, tree, parents, get):
    base, head = parents
    event_base = sha(event["base"]["sha"])
    number = event["number"]
    if (type(number) is not int or number <= 0 or event["base"]["ref"] != "main"
            or event["head"]["repo"]["full_name"] != REPO
            or sha(event["head"]["sha"]) != head):
        raise ValueError("PR event identity does not match checkout")
    current = get("/git/ref/heads/main")
    pr = get(f"/pulls/{number}")
    merge = get(f"/git/commits/{tested}")
    if (current.get("ref") != "refs/heads/main" or current.get("object", {}).get("sha") != base
            or pr.get("number") != number or pr.get("state") != "open"
            or pr.get("base", {}).get("ref") != "main"
            or pr.get("base", {}).get("repo", {}).get("full_name") != REPO
            or pr.get("head", {}).get("repo", {}).get("full_name") != REPO
            or pr.get("head", {}).get("sha") != head or pr.get("merge_commit_sha") != tested
            or merge.get("sha") != tested or merge.get("tree", {}).get("sha") != tree
            or [item["sha"] for item in merge.get("parents", [])] != parents):
        raise ValueError("PR proof current identity does not match exact tested merge")
    if event_base != base:
        comparison = get(f"/compare/{event_base}...{base}")
        if (comparison.get("status") != "ahead" or comparison.get("behind_by") != 0
                or not isinstance(comparison.get("ahead_by"), int) or comparison["ahead_by"] <= 0
                or comparison.get("base_commit", {}).get("sha") != event_base
                or comparison.get("merge_base_commit", {}).get("sha") != event_base):
            raise ValueError("PR event base is not an ancestor of exact tested main")
        print("Stale PR event base reconciled against authenticated exact current merge")
    return number


def main():
    mode = sys.argv[1]
    if mode == "prove":
        tested, tree, parents = revision()
        event = json.load(open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8"))["pull_request"]
        if os.environ["GITHUB_REPOSITORY"] != REPO or os.environ["GITHUB_EVENT_NAME"] != "pull_request":
            raise ValueError("PR proof requires the internal pull request event")
        number = prove_identity(event, tested, tree, parents, request)
        print(MARKER + json.dumps({"repo": REPO, "pr": number,
                                  "head": parents[1], "base": parents[0], "tested": tested,
                                  "tree": tree, "run": int(os.environ["GITHUB_RUN_ID"]),
                                  "attempt": int(os.environ["GITHUB_RUN_ATTEMPT"])}, sort_keys=True))
        return
    if mode != "verify":
        raise ValueError("Unknown proof operation")
    reuse = False
    try:
        if (os.environ["GITHUB_REPOSITORY"] == REPO and os.environ["GITHUB_EVENT_NAME"] == "push"
                and os.environ["GITHUB_REF"] == "refs/heads/main"
                and os.environ.get("QA_REUSE_ENABLED") == "true"):
            head, tree, parents = revision()
            if app_only(parents[0], head):
                run = verify(request, head, tree, parents, dt.datetime.now(dt.timezone.utc))
                if run:
                    reuse = True
                    print(f"Verified full PR QA evidence: run {run}; tree {tree}")
    except Exception as e:
        print(f"QA reuse unavailable ({type(e).__name__}); full QA required")
    output_reuse(reuse)
    if not reuse:
        print("No eligible exact-tree evidence; full QA when code changed.")


if __name__ == "__main__":
    main()
