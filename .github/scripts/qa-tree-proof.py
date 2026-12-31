import datetime as dt
import json
import os
import re
import runpy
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
BROWSER_JOB = "smart / full / client-roster-browser"
BROWSER_STEPS = (
    "Verify actual grouped fields and payment approval states",
    "Render actual Client and Billing pages at desktop and phone widths",
    "Verify canonical Brand Shell and mobile header regression",
    "Verify role-scoped Master settings and tenant license controls",
    "Render actual four-list Billing-reference matrix at 8 widths in both themes",
    "Verify built-in language persistence and mobile/desktop layout",
    "Verify global calendar date and datetime form compatibility",
    "Verify read-only OLT and Switch controls in Chromium (EN/BN)",
    "Inventory and hash synthetic browser evidence",
    "Check artifact budget and prepare compact report",
    "Enforce screenshot evidence retention",
)
REPORT_CAP = runpy.run_path(os.path.join(os.path.dirname(__file__), "artifact-storage.py"))["REPORT_CAP"]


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
    # The exact-tree optimization is deliberately narrower than the app root.
    # Security/shared runtime paths always receive the complete post-merge gate.
    if any(re.search(r"auth|login|session|security|permission|rbac|scope|credential|secret|token|vault|tenant|policy|guard|access|identity|middleware|(?:^|/)(?:core|shared|common)(?:/|[.-])", p, re.I)
           or p in ("workers/app.ts", "app/root.tsx", "app/routes.ts") for p in paths):
        return False
    diff = git("diff", "--unified=3", "--no-renames", base, head, "--", "app/", "workers/")
    sql_context = "\n".join(line[1:] for line in diff.splitlines() if line.startswith(("+", "-", " ")))
    # Embedded D1 DDL is a schema change even when the file extension is TypeScript.
    if re.search(r"\b(?:CREATE|ALTER|DROP)\s+(?:VIRTUAL\s+|UNIQUE\s+|TEMP(?:ORARY)?\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b|\bPRAGMA\s+|\b(?:migrate|migration|schema_version)\b", sql_context, re.I):
        return False
    changed = "\n".join(line[1:] for line in diff.splitlines()
                        if line.startswith(("+", "-")) and not line.startswith(("+++", "---")))
    # A feature file can contain an authorization or credential change too.
    return not re.search(r"auth(?:orization|orize|enticated|entication|enticate|Session)|require(?:Role|Permission|Auth|Owner|Tenant|Scope|Admin)|hasPermission|rbac|csrf|session(?:Id|Token|Cookie)|api[_-]?key|secret|password|access[_-]?token|encrypt|decrypt|tenant[_-]?id|tenantId|branch[_-]?id|pop[_-]?id", changed, re.I)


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



def latest_run(payload, head, number, now):
    runs = payload.get("workflow_runs")
    if not isinstance(runs, list) or payload.get("total_count") != len(runs) or len(runs) >= 100:
        return None
    candidates = []
    seen = set()
    for run in runs:
        run_id = run.get("id")
        if (type(run_id) is not int or run_id <= 0 or run_id in seen
                or run.get("event") != "pull_request" or run.get("head_sha") != head
                or run.get("repository", {}).get("full_name") != REPO
                or run.get("head_repository", {}).get("full_name") != REPO
                or not run.get("pull_requests")):
            return None
        seen.add(run_id)
        if any(p.get("number") == number for p in run["pull_requests"]):
            candidates.append(run)
    if not candidates:
        return None
    latest = max(candidates, key=lambda r: r["id"])
    newest = max(candidates, key=lambda r: (dt.datetime.fromisoformat(r["updated_at"].replace("Z", "+00:00")), r["id"]))
    # An older run rerun after a newer run is ambiguous; never reach back to
    # a historical success when the newest exact-head attempt is not green.
    return latest if latest is newest and run_matches(latest, head, number, now) else None


def passed_steps(jobs, name, required):
    rows = [j for j in jobs if j.get("name") == name]
    if len(rows) != 1 or not passed(jobs, name):
        return False
    steps = rows[0].get("steps", [])
    return all(len([s for s in steps if s.get("name") == step]) == 1
               and any(s.get("name") == step and s.get("status") == "completed"
                       and s.get("conclusion") == "success" for s in steps)
               for step in required)

def jobs_for(run, get):
    run_id, attempt = run["id"], run["run_attempt"]
    if type(run_id) is not int or type(attempt) is not int or run_id <= 0 or attempt <= 0:
        raise ValueError("Invalid workflow run identity")
    # Authenticated latest view retains successful peers after a failed-job
    # rerun of the same immutable original event.
    data = get(f"/actions/runs/{run_id}/jobs?filter=latest&per_page=100")
    jobs = data["jobs"]
    if len(jobs) != data["total_count"] or len(jobs) >= 100:
        raise ValueError("Incomplete job inventory")
    seen = set()
    for job in jobs:
        job_id = job.get("id")
        job_attempt = job.get("run_attempt")
        if (type(job_id) is not int or job_id <= 0 or job_id in seen
                or job.get("run_id") != run_id or job.get("head_sha") != run["head_sha"]
                or type(job_attempt) is not int or not 1 <= job_attempt <= attempt):
            raise ValueError("Unexpected job identity")
        seen.add(job_id)
    return jobs


def artifact_identity(run, jobs, get, now):
    if not passed_steps(jobs, BROWSER_JOB, BROWSER_STEPS):
        return None
    browser = next(j for j in jobs if j["name"] == BROWSER_JOB)
    attempt = browser["run_attempt"]
    payload = get(f"/actions/runs/{run['id']}/artifacts?per_page=100")
    artifacts = payload.get("artifacts")
    if not isinstance(artifacts, list) or payload.get("total_count") != len(artifacts) or len(artifacts) >= 100:
        return None
    name = f"client-roster-visual-review-{run['id']}-{attempt}"
    matches = [a for a in artifacts if a.get("name") == name]
    if len(matches) != 1:
        return None
    artifact = matches[0]
    origin = artifact.get("workflow_run", {})
    artifact_id, size, digest = artifact.get("id"), artifact.get("size_in_bytes"), artifact.get("digest")
    repo_id = run.get("repository", {}).get("id")
    head_repo_id = run.get("head_repository", {}).get("id")
    if (type(artifact_id) is not int or artifact_id <= 0 or type(size) is not int
            or not 0 < size <= REPORT_CAP + 1_000_000
            or not isinstance(digest, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest)
            or artifact.get("expired") is not False
            or type(repo_id) is not int or repo_id <= 0 or head_repo_id != repo_id
            or origin.get("repository_id") != repo_id or origin.get("head_repository_id") != repo_id
            or origin.get("id") != run["id"] or origin.get("head_sha") != run["head_sha"]):
        return None
    expiry = dt.datetime.fromisoformat(artifact["expires_at"].replace("Z", "+00:00"))
    if expiry <= now:
        return None
    return {"id": artifact_id, "attempt": attempt, "digest": digest, "size": size}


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
    query = urllib.parse.urlencode({"event": "pull_request", "head_sha": head, "per_page": 100})
    build = latest_run(get("/actions/workflows/validate.yml/runs?" + query), head, number, now)
    if not build or not passed(jobs_for(build, get), "build"):
        return None
    run = latest_run(get("/actions/workflows/preflight-check.yml/runs?" + query), head, number, now)
    if not run:
        return None
    jobs = jobs_for(run, get)
    if not all(passed(jobs, n) for n in FULL_JOBS | {PROOF_JOB}):
        return None
    if not passed_steps(jobs, "ERP preflight", ("Fast preflight before path selection",
                                              "Select changed paths", "Run isolated checks")):
        return None
    selected = [j for j in jobs if j["name"].startswith("smart / selected")]
    if not selected or any(j.get("conclusion") != "success" or j.get("status") != "completed" for j in selected):
        return None
    job = next(j for j in jobs if j["name"] == PROOF_JOB)
    proof = proof_from_log(get(f"/actions/jobs/{int(job['id'])}/logs", raw=True))
    expected = {"repo": REPO, "pr": number, "head": head, "base": base, "tree": tree,
                "run": int(run["id"]), "attempt": int(run["run_attempt"])}
    if any(proof.get(k) != v for k, v in expected.items()):
        return None
    tested = sha(proof.get("tested"))
    commit = get(f"/git/commits/{tested}")
    if commit.get("sha") != tested or commit.get("tree", {}).get("sha") != tree:
        return None
    if [p["sha"] for p in commit.get("parents", [])] != parents:
        return None
    evidence = artifact_identity(run, jobs, get, now)
    if not evidence or proof.get("artifact") != evidence:
        return None
    return int(run["id"])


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
        run_id, attempt = int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_RUN_ATTEMPT"])
        run = request(f"/actions/runs/{run_id}")
        if (run.get("id") != run_id or run.get("run_attempt") != attempt
                or run.get("event") != "pull_request" or run.get("head_sha") != parents[1]
                or run.get("repository", {}).get("full_name") != REPO
                or run.get("head_repository", {}).get("full_name") != REPO):
            raise ValueError("Unexpected proof workflow identity")
        artifact = artifact_identity(run, jobs_for(run, request), request, dt.datetime.now(dt.timezone.utc))
        if not artifact:
            raise ValueError("Missing exact successful browser evidence")
        print(MARKER + json.dumps({"repo": REPO, "pr": number,
                                  "head": parents[1], "base": parents[0], "tested": tested,
                                  "tree": tree, "run": run_id, "attempt": attempt, "artifact": artifact}, sort_keys=True))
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
