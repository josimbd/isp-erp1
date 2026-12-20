"""Dedicated, bearer-authenticated legacy PayBill proxy through Cloudflare Tunnel."""
import hmac
import json
import os
import re
import signal
import ssl
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DATA = Path("/data")
CONFIG = DATA / "proxy.json"
PATHS = frozenset(("/api/queryBill", "/api/payBill", "/api/searchTransaction"))
MAX_REQUEST = 16384
MAX_RESPONSE = 65536

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

OPENER = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context()))

def https_url(value, origin_only=False):
    u = urllib.parse.urlsplit(value)
    if (u.scheme != "https" or not u.hostname or u.username or u.password
            or u.port not in (None, 443) or u.fragment or (origin_only and (u.path not in ("", "/") or u.query))):
        raise ValueError("Invalid HTTPS configuration")
    return value.rstrip("/") if origin_only else value

def read_https(url, headers=None, data=None, timeout=5, limit=MAX_RESPONSE):
    req = urllib.request.Request(https_url(url), headers={"User-Agent":"JupiterBD-PaymentBackup/1.0", **(headers or {})}, data=data)
    try:
        with OPENER.open(req, timeout=timeout) as response:
            body = response.read(limit + 1)
            if len(body) > limit:
                raise ValueError("Response too large")
            return response.status, body
    except urllib.error.HTTPError as error:
        # Do not follow redirects or expose their target.
        if 300 <= error.code < 400:
            return 502, b"{}"
        body = error.read(limit + 1)
        return error.code, body if len(body) <= limit else b"{}"

def private_write(path, value):
    temporary = path.with_suffix(".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(value)
    os.replace(temporary, path)

def load_config():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    if CONFIG.exists():
        config = json.loads(CONFIG.read_text())
    else:
        url = os.environ.pop("JUPITER_ENROLL_URL", "")
        u = urllib.parse.urlsplit(https_url(url))
        if not re.fullmatch(r"/api/proxy-installer/[0-9a-f-]{36}", u.path):
            raise ValueError("Invalid ERP enrollment path")
        q = urllib.parse.parse_qs(u.query)
        if not re.fullmatch(r"[0-9a-f]{64}", (q.get("token") or [""])[0]) or q.get("format") != ["container"]:
            raise ValueError("Invalid container enrollment")
        status, raw = read_https(url, timeout=15, limit=32768)
        if status != 200:
            raise RuntimeError("Enrollment not accepted; renew installer in ERP")
        config = json.loads(raw)
        validate_config(config)
        config.pop("agentSource", None)
        tunnel_token = config.pop("tunnelToken", "")
        if not re.fullmatch(r"[A-Za-z0-9_+/=-]{32,4096}", tunnel_token):
            raise ValueError("Missing dedicated tunnel credential")
        private_write(DATA / "tunnel.token", tunnel_token)
        private_write(CONFIG, json.dumps(config, separators=(",", ":")))
    validate_config(config)
    return config

def validate_config(c):
    if not re.fullmatch(r"[0-9a-f-]{36}", c["node"]) or not re.fullmatch(r"[0-9a-f]{64}", c["token"]):
        raise ValueError("Invalid node identity")
    for key in ("origin", "upstream"):
        c[key] = https_url(c[key], origin_only=True)
    heartbeat = urllib.parse.urlsplit(https_url(c["heartbeat"]))
    if heartbeat.path != "/api/payments-suite/proxy-heartbeat" or heartbeat.query:
        raise ValueError("Invalid heartbeat endpoint")

def make_handler(c):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass
        def reply(self, status, content):
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
        def authenticated(self):
            return hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + c["token"])
        def do_GET(self):
            if not self.authenticated():
                return self.reply(401, b"{}")
            return self.reply(200 if self.path == "/health" else 404, b"{}")
        def do_POST(self):
            if not self.authenticated():
                return self.reply(401, b"{}")
            if self.path not in PATHS:
                return self.reply(404, b"{}")
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 1 <= length <= MAX_REQUEST:
                    return self.reply(400, b"{}")
                self.connection.settimeout(10)
                data = self.rfile.read(length)
                if len(data) != length:
                    return self.reply(400, b"{}")
                status, raw = read_https(c["upstream"] + self.path, {"Content-Type": self.headers.get("Content-Type", "application/json")}, data, timeout=25)
                return self.reply(status, raw)
            except (OSError, ValueError, urllib.error.URLError):
                return self.reply(502, b"{}")
    return Handler

def heartbeat(c, stop):
    auth = {"Authorization": "Bearer " + c["token"]}
    while not stop.is_set():
        try:
            status, _ = read_https(c["origin"] + "/health", auth)
            if status == 200:
                status, _ = read_https(c["heartbeat"], {**auth, "X-Proxy-Node": c["node"]}, b"")
                if status == 200:
                    print("Proxy heartbeat OK", flush=True)
        except (OSError, ValueError, urllib.error.URLError):
            print("Proxy heartbeat not confirmed", flush=True)
        stop.wait(60)

def main():
    os.umask(0o077)
    config = load_config()
    token_file = DATA / "tunnel.token"
    if not token_file.exists():
        raise RuntimeError("Dedicated tunnel token required")
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    server = ThreadingHTTPServer(("127.0.0.1", 19777), make_handler(config))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    proc = subprocess.Popen([os.environ.get("CLOUDFLARED_BINARY", "/usr/local/bin/cloudflared"), "tunnel", "--no-autoupdate", "run", "--token-file", str(token_file)])
    threading.Thread(target=heartbeat, args=(config, stop), daemon=True).start()
    try:
        while not stop.wait(2):
            if proc.poll() is not None:
                raise RuntimeError("Cloudflare tunnel exited")
    finally:
        server.shutdown()
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()

if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Never write secrets or enrollment URLs to logs.
        print("Payment backup failed; verify enrollment, persistent storage and dedicated tunnel configuration", flush=True)
        raise SystemExit(1)
