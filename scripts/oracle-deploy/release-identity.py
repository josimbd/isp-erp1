#!/usr/bin/env python3
"""One-use owner-approved predecessor recovery; never manufacture a Git SHA."""
import json, os, re, stat, sys, time
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

ACCOUNT = "4cef4754dcb4078128b3ce8bc10269a8"
DEPLOYMENT = "7fb68bd1-5929-4c0f-a494-173d1a2764e4"
VERSION = "adb19b2c-a234-42d0-aed6-6b83757cbb5d"
ANCESTRY = "6d10927cd9debb23ad8d3b3e5d237117c017a420"
IDENTITY = "cf:" + VERSION
MARKER = Path("/usr/local/lib/jupiter-oracle-deploy/identity-recovery.json")
RECEIPT = Path("/var/lib/jupiter-oracle-publish/deployed")

def fail(message):
    raise SystemExit(message)

def root_file(path, private=False):
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & (0o077 if private else 0o022):
        fail("Unsafe recovery file")
    return path.read_text().strip()

def api_identity(token, account):
    if account != ACCOUNT or not token:
        fail("Wrong recovery account")
    req = Request("https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT +
                  "/workers/scripts/isp-erp/deployments",
                  headers={"Authorization": "Bearer " + token, "Accept": "application/json"})
    with urlopen(req, timeout=30) as r:
        result = json.load(r)
    ds = result.get("result", {}).get("deployments", [])
    if not result.get("success") or not ds:
        fail("Cannot verify active Cloudflare deployment")
    d = ds[0]
    versions = d.get("versions", [])
    if d.get("id") != DEPLOYMENT or len(versions) != 1 or versions[0].get("version_id") != VERSION or versions[0].get("percentage") != 100:
        fail("Cloudflare deployment/version pin changed")

def live_header():
    # Avoid redirects: a redirect is not proof of another domain's release.
    from urllib.request import build_opener, HTTPRedirectHandler
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    try:
        response = build_opener(NoRedirect()).open(Request("https://erp.jupiterbd.net/api/dashboard",
            headers={"Cache-Control":"no-cache"}), timeout=20)
    except HTTPError as e:
        response = e
    with response:
        if not (200 <= response.status < 400 or response.status in (401,403)):
            fail("Current ERP HTTP health is not acceptable")
        return response.headers.get("X-Jupiter-Release-SHA", "").strip()

def marker_data(target):
    return {"target":target,"deployment":DEPLOYMENT,"version":VERSION,"ancestry":ANCESTRY}

def check_marker(target):
    value = json.loads(root_file(MARKER))
    if value.get("expires",0) < int(time.time()) or {k:v for k,v in value.items() if k!="expires"} != marker_data(target):
        fail("Recovery is not armed for this exact commit or has expired")

def run(mode, target):
    if not re.fullmatch(r"[a-f0-9]{40}", target) or target == ANCESTRY:
        fail("Invalid recovery target")
    if mode not in {"--check-root","--arm","--check-armed-root","--publisher","--consume"}:
        fail("Invalid recovery operation")
    if mode == "--publisher":
        token,account = os.environ["CLOUDFLARE_API_TOKEN"],os.environ["CLOUDFLARE_ACCOUNT_ID"]
    else:
        if os.geteuid() != 0:
            fail("Recovery authorization requires root")
        token=root_file(Path("/etc/jupiter-oracle-deploy/cloudflare-token"),True)
        account=root_file(Path("/etc/jupiter-oracle-deploy/cloudflare-account"))
    if mode == "--consume":
        check_marker(target)
        if RECEIPT.read_text().strip()!=target or live_header()!=target:
            fail("Cannot consume recovery before exact live verification")
        MARKER.unlink()
        return
    if RECEIPT.read_text().strip()!=ANCESTRY or live_header():
        fail("Recovery requires the approved recorded ancestor and missing live header")
    api_identity(token, account)
    if mode == "--arm":
        value = dict(marker_data(target), expires=int(time.time())+7200)
        try:
            fd=os.open(MARKER,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o644)
        except FileExistsError:
            check_marker(target)
        else:
            os.fchmod(fd,0o644)
            with os.fdopen(fd,"w") as f:
                json.dump(value,f,sort_keys=True)
                f.flush()
                os.fsync(f.fileno())
    elif mode in {"--publisher","--check-armed-root"}:
        check_marker(target)
    print(IDENTITY)

if __name__ == "__main__":
    if len(sys.argv)!=3:
        fail("Expected operation and exact release SHA")
    run(*sys.argv[1:])
