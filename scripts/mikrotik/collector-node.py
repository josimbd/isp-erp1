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
import sqlite3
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
    return ('// ' + MARKER + '\npolkit.addRule(function(action, subject) {\n'
            + '  if (action.id !== "org.freedesktop.systemd1.manage-units" || subject.user !== ' + json.dumps(USER) + ') return;\n'
            + '  var allowed = ' + json.dumps(verbs, sort_keys=True) + ';\n'
            + '  var key = action.lookup("unit");\n'
            + '  if (Object.prototype.hasOwnProperty.call(allowed,key) && allowed[key].indexOf(action.lookup("verb")) >= 0) return polkit.Result.YES;\n});\n')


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


def observed_service_targets(policy):
    states = {}
    known = {"active", "inactive", "failed", "activating", "deactivating", "reloading", "maintenance"}
    for key, unit in SERVICES.items():
        result = command([SYSTEMCTL, "show", "-p", "LoadState", "-p", "ActiveState", unit])
        if result.returncode:
            continue
        properties = dict(line.split("=", 1) for line in result.stdout[:1024].splitlines() if "=" in line)
        if properties.get("LoadState") == "loaded":
            state = properties.get("ActiveState")
            states[key] = state if state in known else "unknown"
    slots = [key for key in PROFILES if key in policy.get("slots", []) and (ETC/"containers.json").is_file()]
    return list(states) + slots, states


def observed_chr_workload(policy, service_health, proc_root=Path("/proc")):
    """Opt-in evidence for the existing fixed unit, never a hypervisor probe."""
    if policy.get("chr_process_inventory") is not True or service_health.get("chr") != "active":
        return None
    unit = SERVICES["chr"]

    def active_pid():
        result = command([SYSTEMCTL, "show", "-p", "ActiveState", "-p", "MainPID", unit], timeout=2)
        rows = result.stdout[:512].splitlines()
        states = [line[12:] for line in rows if line.startswith("ActiveState=")]
        pids = [line[8:] for line in rows if line.startswith("MainPID=")]
        return (pids[0] if result.returncode == 0 and states == ["active"] and len(pids) == 1
                and re.fullmatch(r"[1-9][0-9]{0,9}", pids[0]) else None)

    try:
        pid = active_pid()
        if pid is None:
            return None
        process = proc_root/pid
        executable = os.readlink(process/"exe")
        machine = re.fullmatch(r"qemu-system-(x86_64|i386|aarch64)", Path(executable).name)
        if machine is None or not executable.startswith("/"):
            return None
        with (process/"cgroup").open("rb") as memberships:
            entries = memberships.read(2049)
        if len(entries) > 2048 or not any(
                entry.split(b":", 2)[-1].endswith(b"/"+unit.encode()) for entry in entries.splitlines()):
            return None
        # A concurrent stop/restart cannot be treated as a stable current observation.
        if active_pid() != pid or os.readlink(process/"exe") != executable:
            return None
        return {"chr": {"runtime": "qemu", "architecture": machine[1]}}
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def observed_portable_storage(policy):
    """Read only the bound, root-owned launcher projection; no path or cleanup authority is sent."""
    import stat
    from datetime import datetime
    ident = policy.get("portable_health_installation")
    if type(ident) is not str or not re.fullmatch(r"[a-f0-9]{32}", ident):
        return None
    fds = []
    def take(path, directory, parent=None):
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
        if directory:
            flags |= os.O_DIRECTORY
        fd = os.open(path, flags, dir_fd=parent)
        fds.append(fd)
        attributes = os.fstat(fd)
        if attributes.st_uid != 0 or attributes.st_mode & 0o022 or (
            directory and not stat.S_ISDIR(attributes.st_mode)
        ) or (not directory and (not stat.S_ISREG(attributes.st_mode)
                                 or attributes.st_nlink != 1 or not 0 < attributes.st_size <= 4096)):
            raise ValueError("Untrusted portable storage projection")
        return fd
    try:
        root = take("/run/erp-portable-health", True)
        installation = take(ident, True, root)
        fd = take("collector-health.json", False, installation)
        raw = os.pread(fd, 4097, 0)
        if len(raw) > 4096:
            return None
        data = json.loads(raw)
        if (type(data) is not dict or set(data) - {"schema","installationRef","observedAt","storage","cleanup"}
                or type(data.get("schema")) is not int or data["schema"] != 1 or data.get("installationRef") != ident):
            return None
        stamp = data.get("observedAt")
        if type(stamp) is not str or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z", stamp):
            return None
        observed = int(datetime.fromisoformat(stamp[:-1] + "+00:00").timestamp() * 1000)
        if not 0 <= time.time_ns() // 1_000_000 - observed <= 125_000:
            return None
        storage = data.get("storage")
        if type(storage) is not dict or set(storage) != {"role","total_bytes","used_bytes"} or storage["role"] != "selected":
            return None
        used, total = storage["used_bytes"], storage["total_bytes"]
        if type(used) is not int or type(total) is not int or not 0 <= used <= total < 2**53 or total == 0:
            return None
        report = {"observed_at_ms":observed,"total_bytes":total,"used_bytes":used}
        cleanup = data.get("cleanup")
        if (type(cleanup) is dict and set(cleanup) == {"receipt","removed_files"}
                and type(cleanup["receipt"]) is str and re.fullmatch(r"[a-f0-9]{64}", cleanup["receipt"])
                and type(cleanup["removed_files"]) is int and 1 <= cleanup["removed_files"] <= 128):
            report["cleanup"] = cleanup
        return report
    except (OSError, ValueError, TypeError, OverflowError):
        return None
    finally:
        for fd in reversed(fds):
            os.close(fd)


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
                submit({"op": "heartbeat", **host_observation(), "version": agent_version()})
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


def host_metrics(capacity=None):
    metrics = host_health(capacity=capacity)
    try:
        release = platform.freedesktop_os_release()
    except (AttributeError, OSError):
        release = {}
    metrics["platform"] = {"name": release.get("NAME", platform.system()),
                           "version": release.get("VERSION_ID", platform.release())}
    return metrics


def host_observation():
    # Appended rather than changing the legacy metrics keys; old ERP versions
    # can still consume the unchanged CPU/RAM/disk percentage heartbeat.
    capacity = {}
    metrics = host_metrics(capacity)
    return {"metrics": metrics, **({"resource_capacity": capacity} if capacity else {})}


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
    targets, service_health = observed_service_targets(policy)
    workloads=observed_chr_workload(policy,service_health)
    storage=observed_portable_storage(policy)
    job=submit({"op":"poll","capabilities":available(policy),"targets":targets,"service_health":service_health,
                **({"workload_inventory":workloads} if workloads else {}),
                **({"selected_storage":storage} if storage else {}),**host_observation(),"version":agent_version()}).get("job")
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
