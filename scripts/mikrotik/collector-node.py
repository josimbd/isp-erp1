#!/usr/bin/env python3
"""Independent collector management service for one enrolled node on Ubuntu."""
import argparse
import fcntl
import getpass
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import socket
import stat
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid4

ETC = Path("/etc/jupiter-collector-node")
APP = Path("/usr/local/lib/jupiter-collector-node")
UNIT = "jupiter-collector-node.service"
USER = "jupiter-collector-node"
SERVICES = {"collector": "jupiterbd-oracle-host.service", "chr": "mikrotik-chr.service",
            "messaging-bridge": "jupiter-collector-bridge.service"}
VAULT = {"vault-sync":"jupiter-collector-vault-backup.service","vault-restore-drill":"jupiter-collector-vault-restore.service"}
PROFILES = ("syslog", "messaging", "radius")
LIFECYCLE = ("create", "start", "stop", "remove")
SLOTS = {f"jupiter-slot-{profile}-{op}.service": (profile, op)
         for profile in PROFILES for op in LIFECYCLE}
SYSTEMCTL = "/usr/bin/systemctl"
PAYMENT_PROXY_UNIT = "jupiter-collector-payment-proxy-install.service"
PAYMENT_PROXY_OP = "payment-proxy-install"
PAYMENT_PROXY_POLICY = "payment-proxy.json"
NGINX = "/usr/sbin/nginx"
NGINX_ROOT = Path("/etc/nginx")
PROXY_FILE = "jupiter-payment-proxy"
PROXY_MARKER = "# Managed by JupiterBD isolated payment proxy v1"
PROXY_KEY = "/_jupiter/payment-proxy/health"
PROXY_EGRESS = "/_jupiter/payment-proxy/egress"
HOST_NAME = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}\Z")
SAFE_PATH = re.compile(r"/[a-zA-Z0-9_./-]+\Z")
PATH_PART = re.compile(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,63}\Z")
NGINX_HEADER = re.compile(r"[A-Za-z0-9-]{1,40}\Z")
# Relay only checkout credentials and metadata, never generic identity headers.
PROXY_HEADERS = {"accept", "content-type", "authorization", "x-app-key", "username",
                 "password", "x-km-api-version", "x-km-client-type", "x-km-ip-v4", "x-km-ip-v6", "x-km-client-id"}
HEX = re.compile(r"[a-f0-9]{64}\Z")
NETWORK = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}\Z")
POLKIT = Path("/etc/polkit-1/rules.d/69-jupiter-collector-node.rules")
UNITS = Path("/etc/systemd/system")
MARKER = "# Managed by JupiterBD collector node v1"
RECEIPT = "pending-receipt.json"
# INSERT_SHARED_HOST_SENSORS
# INSERT_SHARED_SNMP_OBSERVER


class ERPRequestError(ValueError):
    def __init__(self, status):
        self.status = status
        super().__init__("ERP request rejected: " + str(status))


def poll_delay(error=None, failures=0):
    # A missing/revoked enrollment needs authenticated operator repair. Back off;
    # never replace a credential or repeatedly hammer the installation's D1.
    if isinstance(error, ERPRequestError) and error.status in (401, 403, 429, 500, 502, 503, 504):
        return min(300, 30 * (2 ** min(max(0, failures - 1), 4)))
    return 20


def origin(value):
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.netloc != url.hostname
            or url.path or url.query or url.fragment or not re.fullmatch(r"[a-z0-9.-]+", url.hostname)):
        raise ValueError("An HTTPS ERP origin is required")
    return url.hostname


def rpc(cfg, key, body):
    connection = http.client.HTTPSConnection(origin(cfg["origin"]), timeout=12)
    try:
        data = json.dumps({"node": cfg["node"], **body}).encode()
        connection.request("POST", "/api/collector/node", body=data,
                           headers={"Content-Type": "application/json", "Authorization": "Bearer " + key})
        response = connection.getresponse()
        if response.status != 200:
            raise ERPRequestError(response.status)
        raw = response.read(16385)
        if len(raw) > 16384:
            raise ValueError("ERP reply too large")
        return json.loads(raw)
    finally:
        connection.close()


def atomic(path, data, mode):
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            os.fchmod(fd, mode)
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, path)
        directory_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        Path(tmp).unlink(missing_ok=True)


def managed(path, text, mode, marker=MARKER):
    data = text.encode()
    if path.is_symlink() or (path.exists() and (path.stat().st_uid != 0 or marker not in path.read_text())):
        raise ValueError("Unmanaged file exists: " + str(path))
    if path.exists() and path.read_bytes() == data:
        return
    atomic(path, data, mode)


def command(argv, *, timeout=35):
    return subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True,
                          text=True, errors="replace", timeout=timeout, check=False)


def docker_slot(profile, action):
    if profile not in PROFILES or action not in LIFECYCLE:
        raise ValueError("Unknown service template")
    policy = json.loads((ETC / "containers.json").read_text())[profile]
    image, network = policy["image"], policy["network"]
    if not re.fullmatch(r"[a-z0-9][a-z0-9./:_-]{0,180}@sha256:[a-f0-9]{64}", image) or not NETWORK.fullmatch(network):
        raise ValueError("Pinned local image and isolated network required")
    docker = "/usr/bin/docker"
    name = "jupiter-slot-" + profile
    label = "net.jupiterbd.collector.slot"
    def inspect(kind, key):
        result = command([docker, kind, "inspect", key])
        if result.returncode:
            if "no such" in result.stderr.lower():
                return None
            raise ValueError("Docker inspection failed")
        return json.loads(result.stdout)[0]
    existing = inspect("container", name)
    if existing and (existing["Config"]["Labels"].get(label) != profile or existing["Config"]["Image"] != image):
        raise ValueError("Unmanaged container or image mismatch")
    if action == "create":
        if existing:
            return
        net = inspect("network", network)
        if not net or net.get("Internal") is not True or net.get("Driver") != "bridge":
            raise ValueError("An isolated internal Docker bridge is required")
        args = ["create", "--pull=never", "--name", name, "--label", label+"="+profile,
                "--network", network, "--read-only", "--user", "65534:65534", "--cap-drop=ALL",
                "--security-opt", "no-new-privileges", "--pids-limit", "64", "--cpus", "0.5",
                "--memory", "128m", "--memory-swap", "128m", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=8m",
                "--log-opt", "max-size=2m", "--log-opt", "max-file=2", image]
    elif not existing:
        if action == "remove":
            return
        raise ValueError("Create the instance first")
    else:
        args = [{"start":"start","stop":"stop","remove":"rm"}[action], name]
    if command([docker]+args).returncode:
        raise ValueError("Container operation failed")


def system_unit(profile, op):
    return f"{MARKER}\n[Unit]\nDescription=Collector isolated {profile} {op}\n[Service]\nType=oneshot\nTimeoutStartSec=45\nExecStart=/usr/bin/python3 -I -B {APP}/node.py --slot {profile} {op}\n"


def rules():
    verbs = {unit:["start","stop","restart"] for unit in SERVICES.values()}
    verbs.update({unit:["start"] for unit in SLOTS})
    verbs.update({unit:["start"] for unit in VAULT.values()})
    verbs[PAYMENT_PROXY_UNIT] = ["start"]
    return ('// ' + MARKER + '\npolkit.addRule(function(action, subject) {\n'
            + '  if (action.id !== "org.freedesktop.systemd1.manage-units" || subject.user !== ' + json.dumps(USER) + ') return;\n'
            + '  var allowed = ' + json.dumps(verbs, sort_keys=True) + ';\n'
            + '  var key = action.lookup("unit");\n'
            + '  if (Object.prototype.hasOwnProperty.call(allowed,key) && allowed[key].indexOf(action.lookup("verb")) >= 0) return polkit.Result.YES;\n});\n')


def payment_proxy_unit():
    return (f"{MARKER}\n[Unit]\nDescription=Install the isolated ERP payment proxy\n"
            "[Service]\nType=oneshot\nTimeoutStartSec=50\nUMask=0077\n"
            "PrivateTmp=yes\nProtectHome=yes\nProtectSystem=strict\n"
            "ProtectKernelTunables=yes\nProtectKernelModules=yes\n"
            "RuntimeDirectory=jupiter-collector-payment-proxy\nRuntimeDirectoryMode=0700\n"
            "ReadWritePaths=/etc/nginx/sites-available /etc/nginx/sites-enabled /run /var/log/nginx\n"
            f"ExecStart=/usr/bin/python3 -I -B {APP}/node.py --install-payment-proxy\n")


def payment_proxy_ready(policy):
    path = ETC / PAYMENT_PROXY_POLICY
    try:
        cfg = path.lstat()
        return (policy.get("allow_payment_proxy") is True and cfg.st_uid == 0
                and stat.S_ISREG(cfg.st_mode) and cfg.st_mode & 0o077 == 0
                and (UNITS / PAYMENT_PROXY_UNIT).is_file() and Path(NGINX).is_file())
    except OSError:
        return False


def proxy_hostname(value):
    if not isinstance(value, str) or len(value) > 253 or not HOST_NAME.fullmatch(value):
        raise ValueError("Expected a configured TLS DNS name")
    if value.rsplit(".", 1)[1] in {"localhost", "internal", "local", "invalid", "test"}:
        raise ValueError("A non-local TLS DNS name is required")
    return value


def payment_proxy_policy(raw):
    fields = {"listen_ip", "port", "server_name", "certificate", "certificate_key", "ca_bundle", "token", "gateways"}
    if not isinstance(raw, dict) or not fields <= set(raw) or not set(raw) <= fields | {"egress"}:
        raise ValueError("Invalid local payment proxy policy")
    ip = ipaddress.ip_address(raw["listen_ip"])
    if ip.is_unspecified or ip.is_multicast or ip.is_link_local or ip.is_loopback:
        raise ValueError("Use a dedicated interface address")
    if type(raw["port"]) is not int or not 1 <= raw["port"] <= 65535:
        raise ValueError("Invalid bind port")
    if not isinstance(raw["token"], str) or not HEX.fullmatch(raw["token"]):
        raise ValueError("A 32-byte generated proxy token is required")
    name = proxy_hostname(raw["server_name"])
    for field in ("certificate", "certificate_key", "ca_bundle"):
        value = raw[field]
        if (not isinstance(value, str) or len(value) > 300 or not SAFE_PATH.fullmatch(value)
                or not value.startswith("/etc/") or ".." in value.split("/") or "//" in value):
            raise ValueError("Invalid TLS file path")
    gateways = raw["gateways"]
    if not isinstance(gateways, dict) or not gateways or not set(gateways).issubset({"bkash", "nagad"}):
        raise ValueError("Unknown payment gateway profile")
    for profile in gateways.values():
        if not isinstance(profile, dict) or set(profile) != {"upstream_host", "routes", "headers"}:
            raise ValueError("Invalid payment gateway profile")
        if proxy_hostname(profile["upstream_host"]) == name:
            raise ValueError("Gateway cannot resolve to the proxy origin")
        headers = profile["headers"]
        if (not isinstance(headers, list) or len(headers) > len(PROXY_HEADERS)
                or any(not isinstance(h, str) or not NGINX_HEADER.fullmatch(h) or h.lower() not in PROXY_HEADERS for h in headers)
                or len(set(h.lower() for h in headers)) != len(headers)):
            raise ValueError("Unapproved payment header")
        routes = profile["routes"]
        if not isinstance(routes, list) or not 1 <= len(routes) <= 32:
            raise ValueError("Payment profile must have a finite route allowlist")
        known = set()
        for route in routes:
            if (not isinstance(route, dict) or set(route) != {"method", "path"}
                    or route["method"] not in ("GET", "POST") or not isinstance(route["path"], str)
                    or len(route["path"]) > 256 or not route["path"].startswith("/")):
                raise ValueError("Invalid payment route")
            parts = route["path"][1:].split("/")
            if any(not PATH_PART.fullmatch(p) and not (p == ":id" and i == len(parts)-1)
                   for i, p in enumerate(parts)) or route["path"] in known:
                raise ValueError("Only literal payment paths and one terminal opaque ID are accepted")
            known.add(route["path"])
        for path in known:
            if path.endswith("/:id") and any(p != path and p.rpartition("/")[0] == path.rpartition("/")[0] for p in known):
                raise ValueError("Ambiguous payment route")
    if "egress" in raw:
        egress = raw["egress"]
        if (not isinstance(egress, dict) or set(egress) != {"host", "path", "source_ip"}
                or not isinstance(egress["path"], str) or len(egress["path"]) > 160
                or not egress["path"].startswith("/")
                or any(not PATH_PART.fullmatch(p) for p in egress["path"][1:].split("/"))):
            raise ValueError("Invalid external egress canary")
        host = proxy_hostname(egress["host"])
        source = ipaddress.ip_address(egress["source_ip"])
        if (host == name or any(g["upstream_host"] == host for g in gateways.values())
                or source.is_unspecified or source.is_multicast or source.is_link_local or source.is_loopback):
            raise ValueError("Egress canary requires a distinct trusted authority and local source")
    return raw


def payment_proxy_revision(cfg):
    return hashlib.sha256(json.dumps(cfg, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def payment_proxy_config(raw):
    cfg = payment_proxy_policy(raw)
    ip = ipaddress.ip_address(cfg["listen_ip"])
    bind = (f"[{ip}]" if ip.version == 6 else str(ip)) + ":" + str(cfg["port"])
    out = [
        PROXY_MARKER, f"# listen: {bind}", "server {", f"  listen {bind} ssl;",
        f'  server_name {cfg["server_name"]};',
        f'  ssl_certificate {cfg["certificate"]};', f'  ssl_certificate_key {cfg["certificate_key"]};',
        "  ssl_protocols TLSv1.2 TLSv1.3;",
        "  access_log off;", "  error_log /dev/null crit;",
        "  server_tokens off;", "  client_max_body_size 256k;",
        '  if ($host != "' + cfg["server_name"] + '") { return 421; }',
        # Local readiness deliberately does not assert the provider-visible egress IP.
        f"  location = {PROXY_KEY} {{",
        '    if ($request_method != GET) { return 405; }',
        '    if ($http_x_proxy_secret != "' + cfg["token"] + '") { return 404; }',
        '    default_type application/json;', '    add_header Cache-Control "no-store" always;',
        f"    add_header X-Jupiter-Proxy-Revision {payment_proxy_revision(cfg)} always;",
        """    return 200 '{"ready":true}';""", "  }",
    ]
    if "egress" in cfg:
        egress = cfg["egress"]
        source = ipaddress.ip_address(egress["source_ip"])
        out.extend([
            f'  location = {PROXY_EGRESS} {{',
            f'    if ($request_uri != "{PROXY_EGRESS}") {{ return 404; }}',
            '    if ($request_method != GET) { return 405; }',
            '    if ($http_x_proxy_secret != "' + cfg["token"] + '") { return 404; }',
            '    proxy_pass_request_headers off;',
            '    proxy_pass_request_body off;',
            '    proxy_set_header Content-Length "";',
            f'    proxy_set_header Host {egress["host"]};',
            f'    proxy_bind {source};',
            '    proxy_ssl_server_name on;',
            f'    proxy_ssl_name {egress["host"]};',
            '    proxy_ssl_verify on;',
            '    proxy_ssl_verify_depth 3;',
            f'    proxy_ssl_trusted_certificate {cfg["ca_bundle"]};',
            '    proxy_next_upstream off;',
            '    proxy_redirect off;',
            '    proxy_hide_header Set-Cookie;',
            '    proxy_hide_header Cache-Control;',
            '    add_header Cache-Control "no-store" always;',
            '    proxy_connect_timeout 4s;',
            '    proxy_read_timeout 5s;',
            f'    proxy_pass https://{egress["host"]}{egress["path"]};',
            '  }',
        ])
    for gateway, profile in sorted(cfg["gateways"].items()):
        for route in profile["routes"]:
            # Match the raw URL too. Nginx normalizes percent escapes and dot segments
            # before choosing a location; no alternate spelling or query can bypass this check.
            pattern = "/" + gateway + "/" + "/".join(
                "[A-Za-z0-9_-]{1,128}" if part == ":id" else part.replace(".", "[.]")
                for part in route["path"][1:].split("/")
            )
            out.extend([
                f'  location ~ "^{pattern}$" {{',
                f'    if ($request_uri !~ "^{pattern}$") {{ return 404; }}',
                f'    if ($request_method != {route["method"]}) {{ return 405; }}',
                '    if ($http_x_proxy_secret != "' + cfg["token"] + '") { return 404; }',
                '    proxy_http_version 1.1;',
                '    proxy_pass_request_headers off;',
                '    proxy_set_header Connection "";',
                f'    proxy_set_header Host {profile["upstream_host"]};',
                '    proxy_ssl_server_name on;',
                f'    proxy_ssl_name {profile["upstream_host"]};',
                '    proxy_ssl_verify on;',
                '    proxy_ssl_verify_depth 3;',
                f'    proxy_ssl_trusted_certificate {cfg["ca_bundle"]};',
                '    proxy_next_upstream off;',
                '    proxy_redirect off;',
                '    proxy_hide_header Set-Cookie;',
                '    proxy_hide_header Cache-Control;',
                '    add_header Cache-Control "no-store" always;',
                '    proxy_connect_timeout 4s;',
                '    proxy_read_timeout 30s;',
            ])
            if "egress" in cfg:
                out.append(f'    proxy_bind {ipaddress.ip_address(cfg["egress"]["source_ip"])};')
            for h in profile["headers"]:
                out.append(f'    proxy_set_header {h} $http_{h.lower().replace("-", "_")};')
            out += [f'    rewrite ^/{gateway}(/.*)$ $1 break;',
                    f'    proxy_pass https://{profile["upstream_host"]};', "  }"]
    return "\n".join(out + ["  location / { return 404; }", "}", ""])


def proxy_directory_ok(path):
    st = path.lstat()
    return stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and st.st_mode & 0o022 == 0


def require_free_proxy_bind(cfg):
    ip = ipaddress.ip_address(cfg["listen_ip"])
    with socket.socket(socket.AF_INET6 if ip.version == 6 else socket.AF_INET, socket.SOCK_STREAM) as sock:
        # Never share or commandeer an existing socket (including wildcard services).
        if ip.version == 6:
            sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        sock.bind((str(ip), cfg["port"]))


def confirm_payment_proxy_listener(cfg):
    """A reload signal alone is not evidence that the proposed vhost is active."""
    expected = payment_proxy_revision(cfg)
    context = ssl.create_default_context(cafile=cfg["ca_bundle"])
    request = (f"GET {PROXY_KEY} HTTP/1.1\r\nHost: {cfg['server_name']}\r\n"
               f"X-Proxy-Secret: {cfg['token']}\r\nConnection: close\r\n\r\n").encode("ascii")
    for attempt in range(3):
        try:
            with socket.create_connection((cfg["listen_ip"], cfg["port"]), timeout=1.5) as raw:
                with context.wrap_socket(raw, server_hostname=cfg["server_name"]) as wrapped:
                    wrapped.sendall(request)
                    response = http.client.HTTPResponse(wrapped, method="GET")
                    try:
                        response.begin()
                        body = response.read(1025)
                        if (response.status == 200 and response.getheader("X-Jupiter-Proxy-Revision") == expected
                                and len(body) <= 1024 and json.loads(body) == {"ready": True}):
                            return
                    finally:
                        response.close()
        except (OSError, ValueError, http.client.HTTPException):
            pass
        if attempt < 2:
            time.sleep(0.25)
    raise ValueError("Reloaded payment proxy listener did not verify")


def apply_payment_proxy(cfg, root=NGINX_ROOT, run=command, write=atomic, require_free=require_free_proxy_bind,
                        verify_listener=confirm_payment_proxy_listener):
    # No rewrite of nginx.conf, package installation, edits to another vhost,
    # or restart of unrelated services. Only our own managed file and symlink.
    candidate = payment_proxy_config(cfg).encode()
    available, enabled = root / "sites-available", root / "sites-enabled"
    if not all(proxy_directory_ok(path) for path in (root, available, enabled)):
        raise ValueError("Nginx sites directories were not safely provisioned")
    site, link = available / PROXY_FILE, enabled / PROXY_FILE
    previous = None
    if os.path.lexists(site):
        st = site.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid or st.st_mode & 0o077 or st.st_size > 131072:
            raise ValueError("Unmanaged proxy configuration exists")
        previous = site.read_bytes()
        if not previous.startswith((PROXY_MARKER + "\n").encode()):
            raise ValueError("Unmanaged proxy configuration exists")
    had_link = os.path.lexists(link)
    if had_link and (not previous or not link.is_symlink() or os.readlink(link) != str(site)):
        raise ValueError("Unmanaged enabled proxy site exists")
    if had_link and previous.splitlines()[1:2] != candidate.splitlines()[1:2]:
        raise ValueError("Binding changes require a separate host maintenance window")
    if not had_link:
        require_free(cfg)
    touched = False
    linked = False
    reload_requested = False
    try:
        if previous != candidate:
            touched = True
            write(site, candidate, 0o600)
        if not had_link:
            link.symlink_to(site)
            linked = True
        # -T both runs the actual Nginx config test and shows which files are
        # included. Do not publish or log this output; it may contain secrets.
        verify = run([NGINX, "-T"], timeout=11)
        if (verify.returncode or "[warn]" in verify.stderr or
                f"# configuration file {link}:" not in verify.stdout.splitlines()):
            raise ValueError("Nginx rejected the isolated proxy config")
        reload_requested = True
        if run([SYSTEMCTL, "reload", "nginx.service"], timeout=11).returncode:
            raise ValueError("Nginx did not acknowledge the reload")
        verify_listener(cfg)
    except (OSError, ValueError, subprocess.SubprocessError):
        if linked:
            link.unlink()
        if touched:
            if previous is None:
                site.unlink(missing_ok=True)
            else:
                write(site, previous, 0o600)
        if reload_requested:
            # Restore previous configuration first; no application requests
            # are replayed. Report failure even if Nginx accepted the restore.
            run([SYSTEMCTL, "reload", "nginx.service"], timeout=11)
        raise


def install_payment_proxy():
    if os.geteuid() != 0 or not proxy_directory_ok(ETC):
        raise ValueError("Root provisioned payment proxy policy is required")
    opts = ETC / "policy.json"
    st = opts.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022 or st.st_size > 32768:
        raise ValueError("Collector opt-in policy is not root-managed")
    policy = json.loads(opts.read_text())
    if not payment_proxy_ready(policy):
        raise ValueError("Payment proxy is not opted in on this host")
    runtime = Path("/run/jupiter-collector-payment-proxy")
    if not proxy_directory_ok(runtime):
        raise ValueError("Use the isolated payment proxy systemd unit")
    with (runtime / "install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        p = ETC / PAYMENT_PROXY_POLICY
        if p.stat().st_size > 32768:
            raise ValueError("Payment proxy policy is too large")
        cfg = payment_proxy_policy(json.loads(p.read_text()))
        apply_payment_proxy(cfg)


def install(cfg, offline=False, token_stdin=False):
    if os.geteuid() != 0:
        raise ValueError("Install once as the host administrator")
    origin(cfg["origin"])
    if not offline and str(UUID(cfg["node"])) != cfg["node"]:
        raise ValueError("Invalid node identity")
    if not Path("/usr/bin/pkcheck").exists() or not POLKIT.parent.is_dir():
        raise ValueError("Ubuntu polkit is required for scoped service control")
    for path in (ETC, APP):
        path.mkdir(mode=0o755, parents=True, exist_ok=True)
        if path.is_symlink() or path.stat().st_uid or path.stat().st_mode & 0o022:
            raise ValueError("Unsafe installation directory")
    # Serialize enrollment and permission installation, including retry after loss of the first reply.
    with (ETC / "install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        config = ETC / "node.json"
        if config.exists():
            saved = json.loads(config.read_text())
            if offline:
                cfg["node"]=saved["node"]
            if any(saved[k] != cfg[k] for k in ("origin","node")):
                raise ValueError("This host is already bound to another node")
        else:
            if offline:
                cfg["node"]=str(uuid4())
            saved = {**cfg, "key": secrets.token_hex(32)}
            atomic(config, json.dumps(saved).encode(), 0o600)
        if not offline:
            try:
                rpc(cfg,saved["key"],{"op":"identify"})
            except ValueError as exc:
                if str(exc) != "ERP request rejected: 401":
                    raise
                ticket = sys.stdin.readline(66).rstrip("\n") if token_stdin else getpass.getpass("One-time enrollment token: ")
                if not HEX.fullmatch(ticket):
                    raise ValueError("Invalid enrollment token")
                rpc(cfg,ticket,{"op":"activate","key_hash":hashlib.sha256(saved["key"].encode()).hexdigest()})
        sysusers = Path("/etc/sysusers.d/jupiter-collector-node.conf")
        sysusers.parent.mkdir(parents=True,exist_ok=True)
        managed(sysusers,MARKER+'\nu '+USER+' - "ERP node management" /nonexistent /usr/sbin/nologin\n',0o644)
        subprocess.run(["/usr/bin/systemd-sysusers",str(sysusers)],check=True)
        agent = APP / "node.py"
        source=Path(__file__).read_text()
        marker="# INSERT_"+"SHARED_HOST_SENSORS"
        if marker in source:
            source=source.replace(marker,Path(__file__).with_name("oracle-host-health.py").read_text(),1)
        marker="# INSERT_"+"SHARED_SNMP_OBSERVER"
        if marker in source:
            source=source.replace(marker,Path(__file__).with_name("oracle-inspector-snmp.py").read_text(),1)
        managed(agent,source,0o644,marker='"""Independent collector management')
        managed(POLKIT,rules(),0o644)
        for unit,(profile,op) in SLOTS.items():
            managed(UNITS / unit,system_unit(profile,op),0o644)
        managed(UNITS / PAYMENT_PROXY_UNIT, payment_proxy_unit(), 0o644)
        if not (ETC/"policy.json").exists():
            atomic(ETC/"policy.json",b'{"diagnostic_networks":[],"slots":[]}\n',0o644)
        main = (MARKER+"\n[Unit]\nDescription=ERP node operations\nAfter=network-online.target\nWants=network-online.target\n"
                "[Service]\nUser="+USER+"\nLoadCredential=node.json:"+str(config)+"\n"
                "ExecStart=/usr/bin/python3 -I -B "+str(agent)+" --run\n"
                "StateDirectory=jupiter-collector-node\nStateDirectoryMode=0700\nRestart=always\nRestartSec=15\n"
                "PrivateDevices=yes\nPrivateTmp=yes\nProtectSystem=strict\nProtectHome=yes\nProtectKernelTunables=yes\n"
                "ProtectKernelModules=yes\nProtectControlGroups=yes\nNoNewPrivileges=yes\nCapabilityBoundingSet=\n"
                "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nUMask=0077\nMemoryMax=160M\nTasksMax=24\n"
                "[Install]\nWantedBy=multi-user.target\n")
        managed(UNITS/UNIT,main,0o644)
        for args in (["daemon-reload"],["enable","--now",UNIT],["restart",UNIT],["is-active","--quiet",UNIT]):
            subprocess.run([SYSTEMCTL]+args,check=True)
        if offline:
            print("Oracle host pairing ID for Ubuntu Collector:",saved["node"]+"."+hashlib.sha256(saved["key"].encode()).hexdigest())
        else:
            print("Node enrolled. Check the Ubuntu Collector page for its heartbeat.")


def approved_address(value, policy):
    addr=ipaddress.ip_address(value)
    if addr.is_loopback or addr.is_link_local or addr.is_multicast or addr.is_unspecified or addr.is_reserved or not isinstance(value,str):
        raise ValueError("Ineligible diagnostic target")
    for prefix in policy.get("diagnostic_networks",[]):
        net=ipaddress.ip_network(prefix,strict=True)
        if net.prefixlen and addr.version==net.version and addr in net:
            return str(addr)
    raise ValueError("Target outside local diagnostic policy")


def available(policy):
    ops=["start","stop","restart","rotate-logs","clean-cache"]
    if policy.get("diagnostic_networks"):
        ops.append("port-check")
        ops.extend(op for op in ("ping","traceroute") if shutil.which(op))
    if policy.get("slots") and (ETC/"containers.json").is_file() and Path("/usr/bin/docker").is_file():
        ops.extend("instance-"+op for op in LIFECYCLE)
    ops.extend(op for op,unit in VAULT.items() if (UNITS/unit).is_file())
    if (UNITS/"jupiter-oracle-deploy-now.service").is_file():
        ops.append("deploy-now")
    if payment_proxy_ready(policy):
        ops.append(PAYMENT_PROXY_OP)
    if read_ready(policy):
        ops.append("inspector-snmp-read")
    return ops


def read_ready(policy):
    # The listener remains running when the separately controlled polling worker
    # is stopped. Its capability then disappears, allowing a configured backup.
    if not callable(globals().get("observe")) or not (
            policy.get("diagnostic_networks") or policy.get("allow_public_snmp_v3") is True):
        return False
    return command([SYSTEMCTL,"is-active",SERVICES["collector"]]).stdout.strip()=="active"


def deliver_read_receipt(path, body, submit):
    try:
        response=submit(body)
    except ERPRequestError as error:
        if error.status!=409:
            raise
        path.unlink()
        return False
    if not isinstance(response,dict) or response.get("accepted") is not True:
        raise ValueError("Invalid read acknowledgment")
    path.unlink()
    return True


def read_cycle(policy, submit, state, binding):
    if not read_ready(policy):
        return
    receipt=state/"pending-inspector-read.json"
    if receipt.exists():
        saved=json.loads(receipt.read_text())
        if not isinstance(saved,dict) or type(saved.get("expires_ms")) is not int:
            raise ValueError("Invalid saved read receipt")
        if saved.get("binding")!=binding or saved["expires_ms"]<=int(time.time()*1000):
            receipt.unlink()
            return
        body=saved.get("body")
        if (not isinstance(body,dict) or body.get("op")!="inspector-ack" or not isinstance(body.get("device"),str)
                or body["device"].startswith("router:") or not isinstance(body.get("lease"),str)
                or set(body)-{"op","device","lease","result","sysName","sysObject","ticks"}):
            raise ValueError("Invalid saved read receipt")
        deliver_read_receipt(receipt,body,submit)
        return
    # Reuse the canonical fixed-scalar GET implementation; no operation queue,
    # RW credentials, arbitrary OIDs or command replay enters this path.
    for _ in range(4):
        if not read_ready(policy):
            return
        task=submit({"op":"inspector-poll"}).get("task")
        if not task:
            return
        if task.get("expires_ms",0)<=int(time.time()*1000):
            return
        try:
            result=observe(task,policy.get("diagnostic_networks",[]),policy.get("allow_public_snmp_v3") is True)
        except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
            result={"result":"invalid_reply"}
        body={"op":"inspector-ack","device":task["device"],"lease":task["lease"],
              **{key:result[key] for key in ("result","sysName","sysObject","ticks") if key in result}}
        if task["device"].startswith("router:"):
            # Keep existing router ACK semantics; only OLT/Switch supports exact recovery.
            try:
                submit(body)
            except ERPRequestError as error:
                if error.status==409:
                    return
                raise
            continue
        if task["expires_ms"]<=int(time.time()*1000):
            return
        # Save only the bounded observation, never the poll task or its credentials.
        atomic(receipt,json.dumps({"binding":binding,"expires_ms":task["expires_ms"],"body":body}).encode(),0o600)
        if not deliver_read_receipt(receipt,body,submit):
            return


def read_worker(cfg,state):
    failures=0
    while True:
        delay=30
        try:
            policy=json.loads((ETC/"policy.json").read_text())
            read_cycle(policy,lambda body:rpc(cfg,cfg["key"],body),state,[cfg["origin"],cfg["node"]])
            failures=0
        except (OSError,ValueError,TypeError,KeyError,http.client.HTTPException,subprocess.SubprocessError) as error:
            failures+=1
            delay=max(30,poll_delay(error,failures))
            print("Assigned read polling deferred",file=sys.stderr,flush=True)
        time.sleep(delay)


def installed_targets(policy):
    services=[key for key,unit in SERVICES.items() if command([SYSTEMCTL,"show","-p","LoadState","--value",unit]).stdout.strip()=="loaded"]
    slots=[key for key in PROFILES if key in policy.get("slots",[]) and (ETC/"containers.json").is_file()]
    return services+slots


def execute(job, policy, state):
    op,target=job["operation"],job["target"]
    if op not in available(policy):
        raise ValueError("Operation unavailable on host")
    if op in ("start","stop","restart") and target in SERVICES:
        unit=SERVICES[target]
        if command([SYSTEMCTL,"show","-p","LoadState","--value",unit]).stdout.strip()!="loaded":
            raise ValueError("Service is not installed")
        result=command([SYSTEMCTL,"--no-ask-password",op,unit])
        active=command([SYSTEMCTL,"is-active",unit]).stdout.strip()
        return result.returncode==0 and active==("inactive" if op=="stop" else "active"),"service state "+active
    if op.startswith("instance-") and target in PROFILES and target in policy.get("slots",[]):
        unit=f"jupiter-slot-{target}-{op[9:]}.service"
        if unit not in SLOTS:
            raise ValueError("Unknown template")
        result=command([SYSTEMCTL,"--no-ask-password","start",unit],timeout=50)
        return result.returncode==0,"container action "+("completed" if result.returncode==0 else "failed")
    if op == PAYMENT_PROXY_OP and target == "payment-proxy":
        result=command([SYSTEMCTL,"--no-ask-password","start",PAYMENT_PROXY_UNIT],timeout=55)
        return result.returncode==0, "Payment proxy configuration verified and loaded" if result.returncode==0 else "Payment proxy installation failed local safety checks"
    if op == "deploy-now" and target == "host":
        result=command([SYSTEMCTL,"--no-ask-password","--no-block","start","jupiter-oracle-deploy-now.service"])
        return result.returncode==0,"Deployment check queued" if result.returncode==0 else "Systemd rejected deployment check"
    if op == "port-check":
        address=approved_address(job.get("address"),policy)
        port=job.get("port")
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError("Device has no configured TCP management port")
        try:
            with socket.create_connection((address,port),timeout=3):
                return True,"TCP management port reachable"
        except OSError:
            return False,"TCP management port did not accept a connection"
    if op in ("ping","traceroute"):
        address=approved_address(job.get("address"),policy)
        args=["ping","-n","-c","3","-W","2",address] if op=="ping" else ["traceroute","-n","-m","12","-q","1","-w","1",address]
        result=command(args,timeout=20)
        lines=[re.sub(r"[^ -~]","",s)[:128] for s in result.stdout.splitlines()[:15]]
        return result.returncode==0,"\n".join(lines) or "No response"
    if op in VAULT and target=="host":
        result=command([SYSTEMCTL,"--no-ask-password","start",VAULT[op]],timeout=7250)
        return result.returncode==0,"Vault verification "+("passed" if result.returncode==0 else "failed")
    if target=="host" and op in ("rotate-logs","clean-cache"):
        file=state/"actions.log"
        if op=="rotate-logs" and file.is_file():
            os.replace(file,state/"actions.previous.log")
        if op=="clean-cache":
            (state/"actions.previous.log").unlink(missing_ok=True)
        return True,"Node action log rotated" if op=="rotate-logs" else "Old node action log removed"
    raise ValueError("Unknown local action")


def run_claim(job, policy, state, submit):
    if job["operation"] not in VAULT:
        return execute(job, policy, state)
    stopped = threading.Event()

    def report_health():
        while not stopped.wait(60):
            try:
                submit({"op": "heartbeat", "metrics": host_metrics(), "version": agent_version()})
            except (OSError, ValueError, http.client.HTTPException):
                continue

    worker = threading.Thread(target=report_health, daemon=True)
    worker.start()
    try:
        return execute(job, policy, state)
    finally:
        stopped.set()
        worker.join(15)


def forward_release_events(state, submit):
    for producer in ("qa","publish"):
        journal=Path("/var/lib/jupiter-oracle-"+producer)/"events.db"
        if not journal.is_file():
            continue
        cursor=state/("release-cursor-"+producer)
        seq=int(cursor.read_text()) if cursor.exists() else 0
        with sqlite3.connect(journal.as_uri()+"?mode=ro",uri=True,timeout=1) as db:
            rows=db.execute("SELECT seq,id,stamp,sha,stage,outcome,detail FROM events WHERE seq>? ORDER BY seq LIMIT 12",(seq,)).fetchall()
        for seq,identity,*data in rows:
            submit({"op":"deploy-event","id":identity,"event":"deploy "+" ".join(data).rstrip()})
            atomic(cursor,str(seq).encode(),0o600)


def host_metrics():
    metrics = host_health()
    try:
        release = platform.freedesktop_os_release()
    except (AttributeError, OSError):
        release = {}
    metrics["platform"] = {"name": release.get("NAME", platform.system()),
                           "version": release.get("VERSION_ID", platform.release())}
    return metrics


def agent_version():
    return hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


def cycle(cfg,state):
    policy=json.loads((ETC/"policy.json").read_text())
    def submit(body):
        return rpc(cfg,cfg["key"],body)
    try:
        forward_release_events(state,submit)
    except (OSError,ValueError,http.client.HTTPException,sqlite3.Error):
        print("Deployment log delivery deferred",file=sys.stderr,flush=True)
    receipt=state/RECEIPT
    if receipt.exists():
        saved=json.loads(receipt.read_text())
        if saved["expires_ms"]<=int(time.time()*1000):
            receipt.unlink()
        else:
            submit(saved)
            receipt.unlink()
    job=submit({"op":"poll","capabilities":available(policy),"targets":installed_targets(policy),"metrics":host_metrics(),"version":agent_version()}).get("job")
    if not job:
        return
    if job["expires_ms"]<=int(time.time()*1000):
        return
    # Claims are single-delivery. Never execute a lost or ambiguous claim a second time.
    try:
        ok,summary=run_claim(job,policy,state,submit)
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        ok,summary=False,"Action failed local checks or did not complete"
    body={"op":"ack","id":job["id"],"lease":job["lease"],"expires_ms":job["expires_ms"],"ok":ok,"result":summary[:2048]}
    atomic(receipt,json.dumps(body).encode(),0o600)
    submit(body)
    receipt.unlink()
    log=state/"actions.log"
    if log.exists() and log.stat().st_size>65536:
        os.replace(log,state/"actions.previous.log")
    with log.open("a") as out:
        print(job["id"],job["operation"],"passed" if ok else "failed",file=out)


def main():
    args=argparse.ArgumentParser()
    choices=args.add_mutually_exclusive_group(required=True)
    choices.add_argument("--install",nargs=2,metavar=("ERP_ORIGIN","NODE_ID"))
    choices.add_argument("--prepare",metavar="ERP_ORIGIN")
    choices.add_argument("--slot",nargs=2,metavar=("PROFILE","ACTION"))
    choices.add_argument("--run",action="store_true")
    choices.add_argument("--install-payment-proxy",action="store_true")
    args.add_argument("--token-stdin",action="store_true")
    opts=args.parse_args()
    if opts.token_stdin and not opts.install:
        args.error("--token-stdin requires --install")
    if opts.install:
        install(dict(zip(("origin","node"),opts.install)),token_stdin=opts.token_stdin)
    elif opts.prepare:
        install({"origin":opts.prepare},offline=True)
    elif opts.slot:
        docker_slot(*opts.slot)
    elif opts.install_payment_proxy:
        install_payment_proxy()
    else:
        cfg=json.loads((Path(os.environ["CREDENTIALS_DIRECTORY"])/"node.json").read_text())
        state=Path(os.environ["STATE_DIRECTORY"])
        # Slow device reads never block management commands or health reporting.
        threading.Thread(target=read_worker,args=(cfg,state),daemon=True).start()
        failures=0
        while True:
            delay=poll_delay()
            try:
                cycle(cfg,state)
                failures=0
            except (OSError,ValueError,KeyError,TypeError,http.client.HTTPException,subprocess.SubprocessError) as error:
                failures+=1
                delay=poll_delay(error,failures)
                if isinstance(error,ERPRequestError) and error.status in (401,403):
                    print("ERP enrollment unavailable. Verify this node in Collector & Nodes; retry backed off.",file=sys.stderr,flush=True)
                else:
                    print("ERP poll unavailable",file=sys.stderr,flush=True)
            time.sleep(delay)


if __name__=="__main__":
    main()
