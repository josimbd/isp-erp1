import argparse
import datetime as dt
import os
import re
import subprocess
import urllib.parse
import urllib.request

REPO = "josimbd/isp-erp1"


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def sha(s):
    if not re.fullmatch(r"[a-f0-9]{40}", s):
        raise ValueError("Invalid commit SHA")
    return s


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("Release health endpoint must not redirect")


def live_sha(url):
    u = urllib.parse.urlsplit(url)
    if u.scheme != "https" or not u.hostname or u.username or u.password or u.fragment:
        raise ValueError("Configure an HTTPS production health URL")
    req = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
    with urllib.request.build_opener(NoRedirect).open(req, timeout=20) as response:
        if response.status != 200:
            raise ValueError("Live health check did not return 200")
        return sha(response.headers["X-Jupiter-Release-Sha"])


def verify_main(candidate):
    if os.environ["GITHUB_REPOSITORY"] != REPO or os.environ["GITHUB_REF"] != "refs/heads/main":
        raise ValueError("Checkpoint requires the approved new repository Main")
    if git("rev-parse", "HEAD") != sha(candidate) or os.environ["GITHUB_SHA"] != candidate:
        raise ValueError("Candidate does not match checkout and event")
    remote = git("ls-remote", "origin", "refs/heads/main").split()
    if len(remote) != 2 or remote[0] != candidate:
        raise ValueError("Main moved; requalify before release")


def verify_stable(stable, candidate, url):
    if stable == candidate:
        raise ValueError("Checkpoint must identify the prior live source, not the candidate")
    subprocess.run(["git", "merge-base", "--is-ancestor", sha(stable), sha(candidate)], check=True)
    if live_sha(url) != stable:
        raise ValueError("Prior live source differs from stable checkpoint")


def tag_pattern(tag):
    return re.fullmatch(r"stable-before-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}-[a-f0-9]{12}", tag)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("mode", choices=("create", "verify"))
    p.add_argument("--candidate", required=True)
    p.add_argument("--stable")
    p.add_argument("--tag")
    args = p.parse_args()
    candidate = sha(args.candidate)
    verify_main(candidate)
    url = os.environ["ERP_RELEASE_HEALTH_URL"]
    if args.mode == "create":
        stable = sha(args.stable)
        verify_stable(stable, candidate, url)
        tag = dt.datetime.now(dt.timezone.utc).strftime("stable-before-%Y%m%dT%H%M%SZ-") + stable[:12] + "-" + candidate[:12]
        git("-c", "user.name=JupiterBD Release", "-c", "user.email=jupiterbd-release@example.invalid",
            "tag", "-a", tag, stable, "-m", f"Stable: {stable}\nCandidate: {candidate}")
        git("push", "origin", "refs/tags/" + tag)
        git("fetch", "origin", "refs/tags/" + tag + ":refs/tags/" + tag)
        if git("rev-parse", tag + "^{commit}") != stable:
            raise ValueError("Tag readback did not match prior stable SHA")
        print("Verified release checkpoint: " + tag)
    else:
        tag = args.tag or ""
        if not tag_pattern(tag):
            raise ValueError("Provide the exact dated stable checkpoint tag")
        git("fetch", "origin", "refs/tags/" + tag + ":refs/tags/" + tag)
        if git("cat-file", "-t", tag) != "tag":
            raise ValueError("Checkpoint must be annotated")
        stable = sha(git("rev-parse", tag + "^{commit}"))
        if not tag.endswith("-" + stable[:12] + "-" + candidate[:12]):
            raise ValueError("Tag is not bound to this candidate")
        note = git("for-each-ref", "--format=%(contents)", "refs/tags/" + tag)
        if f"Stable: {stable}" not in note.splitlines() or f"Candidate: {candidate}" not in note.splitlines():
            raise ValueError("Tag annotation does not match exact commits")
        verify_stable(stable, candidate, url)
        print("Verified stable source checkpoint: " + tag)


if __name__ == "__main__":
    main()
