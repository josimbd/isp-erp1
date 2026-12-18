#!/usr/bin/env python3
"""Phase 5 portable ERP installer candidate. No live traffic or cloud calls."""
import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time
import tarfile
from datetime import datetime, timezone
import uuid

NATIVE = frozenset(("ext4","xfs","btrfs"))
SAFE = re.compile(r"/[a-zA-Z0-9_./-]*\Z")
DIGEST = re.compile(r"[a-f0-9]{64}\Z")
EVENT = re.compile(r"[0-9]{20}-[a-f0-9]{32}\.launch\.log\Z")
STATUSES = frozenset(("runtime-start","runtime-exit","cleanup"))
CONTROL = Path("/var/lib/erp-portable")
UNITS = Path("/etc/systemd/system")
SYSTEM_PYTHON = "/usr/bin/python3"
REPORTS = Path("/run/erp-portable-health")

def require(condition, message):
    if not condition:
        raise ValueError(message)

def run(*args, capture=False, quiet=False):
    return subprocess.run(args, check=True, text=True,
                          stdout=subprocess.PIPE if capture else subprocess.DEVNULL if quiet else None).stdout

def read_small(path, limit=65536):
    with path.open("rb") as f:
        buf=f.read(limit+1)
    require(len(buf)<=limit,"Input file is too large")
    return buf

def sha_file(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()

def secure_path(path):
    p=Path(path)
    require(p.is_absolute() and SAFE.fullmatch(str(p)) and p.resolve()==p,"Choose an absolute native path without symlinks, spaces or separators other than '/'")
    return p

def controlled_dir(p, mode=0o700):
    p=secure_path(p)
    for parent in [p,*p.parents]:
        s=parent.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid==os.geteuid() and not s.st_mode&0o022,
                "Installation directory ancestry is not controlled by the service account")
    s=p.stat()
    require(stat.S_IMODE(s.st_mode)==mode,"Installation directory permissions changed")
    return p

def private_file(p):
    p=secure_path(p)
    s=p.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_uid==os.geteuid() and s.st_nlink==1 and not s.st_mode&0o077,
            "Private regular input file required")
    return p

def mkdir_private(p):
    p.mkdir(mode=0o700)
    return controlled_dir(p)

def write_new(path, data, mode=0o600):
    fd=os.open(path,os.O_CREAT|os.O_WRONLY|os.O_EXCL|os.O_NOFOLLOW,mode)
    with os.fdopen(fd,"wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())

def mount_identity(p):
    o=json.loads(run("findmnt","--json","--evaluate","--target",str(p),
                     "--output","TARGET,SOURCE,UUID,FSTYPE,OPTIONS",capture=True))
    items=o.get("filesystems",[])
    require(len(items)==1,"No unique mount identity")
    m=items[0]
    target=secure_path(m["target"])
    require(m["fstype"] in NATIVE and m["uuid"] and re.fullmatch(r"[a-zA-Z0-9-]{4,128}",m["uuid"])
            and "rw" in (m["options"] or "").split(","),"Mount must be local native, writable, and have a stable filesystem UUID")
    require(Path(m["source"].split("[",1)[0]).is_block_device(),"Mount source is not a local block device")
    return {"target":str(target),"uuid":m["uuid"],"fstype":m["fstype"]}

def assert_persistent(m):
    if m["target"]=="/":
        return
    o=json.loads(run("findmnt","--fstab","--json","--output","TARGET,SOURCE,FSTYPE,OPTIONS",capture=True))
    matching=[r for r in o.get("filesystems",[]) if r["target"]==m["target"]]
    require(len(matching)==1,"Configure the volume's persistent UUID mount before running ERP; installer does not edit fstab")
    r=matching[0]
    require(r["source"].lower()==("uuid="+m["uuid"]).lower() and r["fstype"]==m["fstype"]
            and not {"noauto","ro"}.intersection((r["options"] or "").split(",")),
            "A writable automatic persistent mount by UUID is required")

def validate_manifest(data):
    required={"schema","artifact","archiveSha256","imageId","uid","gid"}
    require(type(data) is dict and set(data)==required and type(data["schema"]) is int and data["schema"]==1
            and data["artifact"]=="portable-erp-runtime", "Not an approved serving runtime manifest")
    require(type(data["archiveSha256"]) is str and DIGEST.fullmatch(data["archiveSha256"])
            and type(data["imageId"]) is str and data["imageId"].startswith("sha256:")
            and DIGEST.fullmatch(data["imageId"][7:]),"SHA-256 identifiers required")
    require(all(type(data[k]) is int and 0<data[k]<=65534 for k in ("uid","gid")),"Signed runtime must run non-root")
    return data

def load_artifact(bundle,key):
    manifest=bundle/"manifest.json"
    signature=bundle/"manifest.sig"
    require(manifest.is_file() and signature.is_file() and key.is_file(),"Signed bundle and trusted public key required")
    # Verify the exact bytes that are parsed, without opening mutable manifest
    # contents a second time after verification.
    raw=read_small(manifest)
    subprocess.run(["openssl","dgst","-sha256","-verify",str(key),"-signature",str(signature)],
                   input=raw,stdout=subprocess.DEVNULL,check=True)
    return validate_manifest(json.loads(raw))

def assert_untagged_archive(path,image_id):
    # Docker load may replace a tag already used elsewhere. Admit a single
    # digest-addressed archive without repository names/tags.
    with tarfile.open(path,mode="r:*") as archive:
        manifests=[m for m in archive if m.name=="manifest.json"]
        require(len(manifests)==1 and manifests[0].isfile() and manifests[0].size<=65536,
                "Expected one bounded Docker archive manifest")
        stream=archive.extractfile(manifests[0])
        entries=json.load(stream)
        require(type(entries) is list and len(entries)==1 and type(entries[0]) is dict and not entries[0].get("RepoTags"),
                "Reject tagged or multi-image loads to preserve existing images")
        config=entries[0].get("Config")
        image_digest=image_id[7:]
        require(config in (image_digest+".json","blobs/sha256/"+image_digest),"Archive config differs from signed image ID")
        member=archive.getmember(config)
        require(member.isfile() and member.size<4194304 and hashlib.sha256(archive.extractfile(member).read()).hexdigest()==image_digest,
                "Archive config digest mismatch")
        legacy=[m for m in archive.getmembers() if m.name=="repositories"]
        require(len(legacy)<=1,"Ambiguous archive repository metadata")
        if legacy:
            require(legacy[0].isfile() and legacy[0].size<=512
                    and json.load(archive.extractfile(legacy[0]))=={},"Legacy tagged archives are not admitted")

def volume_bytes(p):
    v=os.statvfs(p)
    used=(v.f_blocks-v.f_bfree)*v.f_frsize
    total=used+v.f_bavail*v.f_frsize
    require(0<=used<=total<=2**53-1 and total>0,"Unknown selected volume usage")
    return total,used

def usage(p):
    total,used=volume_bytes(p)
    return (used*100)//total

def add_event(logs,installation,status):
    require(status in STATUSES,"Unknown event")
    name=f"{time.time_ns():020d}-{uuid.uuid4().hex}.launch.log"
    write_new(logs/name,f"{installation}\n{status}\n".encode())

def sweep(logs,installation,used=usage,backing_full=False):
    """Exact private spool only; business/application logs are a distinct mount."""
    count=0
    if not backing_full and used(logs)<90:
        return count
    dirfd=os.open(logs,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        root=os.fstat(dirfd)
        require(root.st_uid==os.geteuid() and stat.S_IMODE(root.st_mode)==0o700,"Unknown log spool ownership")
        for name in sorted(os.listdir(dirfd)):
            if not EVENT.fullmatch(name):
                continue
            if count>=128:
                break
            try:
                fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=dirfd)
            except OSError:
                continue
            with os.fdopen(fd,"rb") as f:
                s=os.fstat(f.fileno())
                if not stat.S_ISREG(s.st_mode) or s.st_dev!=root.st_dev or s.st_uid!=root.st_uid or s.st_nlink!=1 or s.st_mode&0o077 or s.st_size>512:
                    continue
                try:
                    body=f.read(513).decode("ascii").splitlines()
                    if len(body)!=2 or body[0]!=installation or body[1] not in STATUSES:
                        continue
                    cur=os.stat(name,dir_fd=dirfd,follow_symlinks=False)
                    if (cur.st_dev,cur.st_ino,cur.st_nlink)!=(s.st_dev,s.st_ino,1):
                        continue
                    if not backing_full and used(logs)<90:
                        break
                    os.unlink(name,dir_fd=dirfd)
                    count+=1
                except (UnicodeError,FileNotFoundError):
                    continue
    finally:
        os.close(dirfd)
    return count

def cleanup(c,root,logs,state,backing_pressure=0):
    before=usage(root)
    if before<90 and backing_pressure<90:
        return 0
    count=sweep(logs,c["id"],used=usage,backing_full=backing_pressure>=90)
    if count:
        add_event(logs,c["id"],"cleanup")
        value={"schema":1,"installationId":c["id"],"volumeUuid":c["mount"]["uuid"],
               "observedAt":datetime.now(timezone.utc).isoformat().replace("+00:00","Z"),
               "usedPercentBefore":before,"usedPercentAfter":usage(root),
               "backingPercent":backing_pressure,"removedCount":count}
        path=state.parent/"last-cleanup.json"
        store_atomic(path,value)
    return count

def store_atomic(path,value,mode=0o600):
    tmp=path.with_name(".state-"+uuid.uuid4().hex)
    write_new(tmp,(json.dumps(value,sort_keys=True,separators=(",",":"))+"\n").encode())
    if mode!=0o600: tmp.chmod(mode)
    os.replace(tmp,path)

def boot_id():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()

def backing_authorized(c,state):
    if not c.get("requiresBackingGuard",False):
        return
    evidence=json.loads(read_small(private_file(state.parent/"backing-guard.json"),4096))
    require(evidence.get("boot")==boot_id() and type(evidence.get("seen")) in (float,int)
            and 0<=time.monotonic()-evidence["seen"]<=125
            and type(evidence.get("percent")) is int and 0<=evidence["percent"]<90,
            "Windows storage observation missing, stale, or at cap; runtime stays stopped")

def publish_health(c,root,state,backing=None):
    if not c.get("collectorHealth",False):
        return
    require(mount_identity(root)==c["mount"],"Refusing health projection for unverified mount")
    total,used=backing if backing else volume_bytes(root)
    require(type(used) is int and type(total) is int and 0<=used<=total<=2**53-1 and total>0,
            "Invalid selected-volume byte counts")
    observed=datetime.now(timezone.utc)
    value={"schema":1,"installationRef":c["id"],"observedAt":observed.isoformat().replace("+00:00","Z"),
           "storage":{"role":"selected","total_bytes":total,"used_bytes":used}}
    receipt=state.parent/"last-cleanup.json"
    if receipt.exists():
        try:
            raw=read_small(private_file(receipt),4096)
            prior=json.loads(raw)
            sent=datetime.fromisoformat(prior["observedAt"].replace("Z","+00:00"))
            if (prior.get("schema")==1 and prior["installationId"]==c["id"] and prior["volumeUuid"]==c["mount"]["uuid"]
                and 0<prior["removedCount"]<=128 and 0<=(observed-sent).total_seconds()<=300):
                value["cleanup"]={"receipt":hashlib.sha256(raw).hexdigest(),"removed_files":prior["removedCount"]}
        except (OSError,ValueError,KeyError,TypeError):
            pass  # No receipt is safer than an ambiguous or untrusted receipt.
    for path in (REPORTS,REPORTS/c["id"]):
        if not path.exists():
            # Startup UMask 0077; the projection is deliberately readable.
            path.mkdir(mode=0o700)
            path.chmod(0o755)
        controlled_dir(path,mode=0o755)
    store_atomic(REPORTS/c["id"]/"collector-health.json",value,mode=0o644)

def local_engine(*args, **kw):
    # Force the genuine local rootful engine. Never honor a caller's Docker
    # context, remote host, credentials directory or an implicit image pull.
    env={k:v for k,v in os.environ.items() if not k.startswith("DOCKER_")}
    return subprocess.run(["/usr/bin/docker","--host","unix:///var/run/docker.sock",*args],
                          check=True,text=True,env=env,
                          stdout=subprocess.PIPE if kw.get("capture") else subprocess.DEVNULL if kw.get("quiet") else None).stdout

def unit_text(config):
    instance=config["id"]
    control=CONTROL/instance
    return f"""[Unit]
Description=Portable ERP instance {instance}
Requires=docker.service
After=docker.service
RequiresMountsFor={config['mount']['target']}
[Service]
Type=simple
ExecStart={SYSTEM_PYTHON} {control}/launcher.py run --state {control}/state.json
Restart=always
RestartSec=15
KillMode=mixed
TimeoutStopSec=45
UMask=0077
NoNewPrivileges=yes
[Install]
WantedBy=multi-user.target
"""

def volume_guard(c):
    root=controlled_dir(c["storage"])
    require(mount_identity(root)==c["mount"],"Selected mount unavailable or its identity changed; refuse root-disk fallback")
    require(read_small(private_file(root/"owner"),128).decode()==c["id"],"Owner marker does not match this installation")
    logs=controlled_dir(root/"launcher-logs")
    require(mount_identity(logs)==c["mount"],"Log spool is off the selected filesystem")
    for name in ("data","logs"):
        child=secure_path(root/name)
        s=child.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid==c["manifest"]["uid"] and s.st_gid==c["manifest"]["gid"]
                and stat.S_IMODE(s.st_mode)==0o700 and mount_identity(child)==c["mount"],
                "Application storage is not the original protected directory")
    return root, logs

def validated_ports(host,container):
    if host is None and container is None:
        return None
    require(type(host) is int and 1024<=host<=65535 and type(container) is int and 1<=container<=65535,
            "Provide both host and container ports; only unprivileged host ports are admitted")
    return {"host":host,"container":container}

def loopback_publish(ports):
    if ports is None:
        return []
    value=validated_ports(ports["host"],ports["container"])
    items=json.loads(run("ip","-json","-4","address","show",capture=True))
    candidates=[a.get("local","") for item in items if "LOOPBACK" in item.get("flags",[])
                for a in item.get("addr_info",[]) if a.get("family")=="inet"]
    address=next((p for p in candidates if ipaddress.IPv4Address(p).is_loopback),None)
    require(address,"Could not discover local loopback safely")
    return ["--publish",f"{address}:{value['host']}:{value['container']}/tcp"]

def daemon(c,state):
    import signal
    root,logs=volume_guard(c)
    m=c["manifest"]
    name="erp-portable-"+c["id"]
    # Cleanup cannot miss the volume check; it is repeated throughout life.
    proc=None
    def stop(signum,_frame):
        if proc and proc.poll() is None:
            try: local_engine("stop","--time","30",name,quiet=True)
            except subprocess.CalledProcessError: proc.terminate()
        raise SystemExit(128+signum)
    signal.signal(signal.SIGTERM,stop)
    signal.signal(signal.SIGINT,stop)
    backing_authorized(c,state)
    cleanup(c,root,logs,state)
    if not c.get("requiresBackingGuard",False): publish_health(c,root,state)
    require(usage(root)<90,"Selected volume is still at its storage cap; no protected file was deleted")
    add_event(logs,c["id"],"runtime-start")
    args=["/usr/bin/docker","--host","unix:///var/run/docker.sock","run","--rm","--pull","never",
          "--name",name,"--user",f"{m['uid']}:{m['gid']}","--read-only","--cap-drop","ALL",
          "--security-opt","no-new-privileges","--log-driver","none",
          "--env-file",str(private_file(state.parent/"runtime.env")),
          "--tmpfs","/tmp:rw,nosuid,nodev,size=128m",
          "--mount",f"type=bind,source={root/'data'},target=/var/lib/erp/data",
          "--mount",f"type=bind,source={root/'logs'},target=/var/lib/erp/logs",
          *loopback_publish(c.get("ports")),m["imageId"]]
    for k,v in list(os.environ.items()):
        if k.startswith("DOCKER_"): os.environ.pop(k)
    with subprocess.Popen(args,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL) as proc:
        while True:
            try:
                if proc.wait(timeout=60)==0: break
                raise ValueError("Serving image exited unsuccessfully")
            except subprocess.TimeoutExpired:
                try:
                    volume_guard(c)
                    backing_authorized(c,state)
                    cleanup(c,root,logs,state)
                    if not c.get("requiresBackingGuard",False): publish_health(c,root,state)
                    # No loss is permitted merely to achieve a percentage.
                    require(usage(root)<90,"Selected volume remains at cap")
                except Exception:
                    try: local_engine("stop","--time","30",name,quiet=True)
                    except subprocess.CalledProcessError: proc.terminate()
                    raise
    volume_guard(c)
    add_event(logs,c["id"],"runtime-exit")

def install(a):
    require(os.geteuid()==0,"Install is an explicit elevated local operation")
    require(a.confirm=="INSTALL","Explicit INSTALL confirmation required")
    require(Path("/proc/1/comm").read_text().strip()=="systemd","systemd PID 1 is required")
    os.umask(0o077)
    mount=secure_path(a.mount)
    m=mount_identity(mount)
    require(m["target"]==str(mount),"Choose the exact mounted filesystem root")
    require(mount.stat().st_uid==0 and not mount.stat().st_mode&0o022,"Choose a protected local mount")
    assert_persistent(m)
    require(usage(mount)<90,"Volume has insufficient safe headroom")
    bundle=Path(a.bundle).resolve(strict=True)
    key=Path(a.trusted_key).resolve(strict=True)
    require(shutil.which("openssl"),"Native dependency 'openssl' required to verify the bundle")
    signed=load_artifact(bundle,key)
    image=bundle/"image.tar"
    require(image.is_file(),"Missing image archive")
    ports=validated_ports(a.host_port,a.container_port)
    env_path=Path(a.runtime_env)
    env_path=private_file(env_path)
    runtime_env=read_small(env_path)
    require(b"\x00" not in runtime_env,"Runtime environment is not plain text")
    new_engine=not Path("/usr/bin/docker").is_file()
    if new_engine:
        require(not shutil.which("docker"),"Non-distro Docker found; refusing to change the existing installation")
        require(a.install_dependencies,"Pass --install-dependencies to install distro Docker")
        require(re.search(r"^ID=ubuntu$",Path("/etc/os-release").read_text(),re.M),"Dependency automation supports Ubuntu only")
        run("/usr/bin/apt-get","update")
        run("/usr/bin/apt-get","install","-y","--no-install-recommends","docker.io")
    # Only a private staged copy is fed to Docker; source-file swaps cannot
    # turn a verified checksum into a different loaded image.
    CONTROL.mkdir(mode=0o700,exist_ok=True)
    controlled_dir(CONTROL)
    install_id=uuid.uuid4().hex
    ctrl=mkdir_private(CONTROL/install_id)
    require(mount_identity(mount)==m,"Selected disk changed during setup")
    root=mkdir_private(mount/("erp-portable-"+install_id))
    staged=root/"staged-image.tar"
    v=os.statvfs(root)
    cap=max(0,((v.f_blocks-v.f_bfree+v.f_bavail)*90//100-(v.f_blocks-v.f_bfree)-1)*v.f_frsize)
    size=image.stat().st_size
    require(0<size<cap,"Signed image staging would exhaust selected volume headroom")
    try:
        with image.open("rb") as src, staged.open("xb") as dst:
            remaining=size
            while remaining:
                b=src.read(min(1024*1024,remaining))
                require(b,"Truncated image")
                dst.write(b)
                remaining-=len(b)
            require(not src.read(1),"Image changed during staging")
        require(sha_file(staged)==signed["archiveSha256"],"Signed image checksum mismatch")
        assert_untagged_archive(staged,signed["imageId"])
        if new_engine:
            run("systemctl","enable","--now","docker.service")
        else:
            # Do not silently alter an existing Docker daemon's boot policy.
            run("systemctl","is-enabled","docker.service",quiet=True)
            run("systemctl","is-active","docker.service",quiet=True)
        local_engine("image","load","--input",str(staged),quiet=True)
        info=local_engine("image","inspect","--format","{{.Id}}",signed["imageId"],capture=True)
        require(info.strip()==signed["imageId"],"Loaded image differs from signed runtime")
    finally:
        if mount_identity(root)==m:
            staged.unlink(missing_ok=True)
    require(mount_identity(root)==m,"Selected disk changed during setup")
    write_new(root/"owner",install_id.encode())
    for name in ("data","logs"):
        p=mkdir_private(root/name)
        os.chown(p,signed["uid"],signed["gid"])
    mkdir_private(root/"launcher-logs")
    c={"schema":1,"id":install_id,"mount":m,"storage":str(root),"manifest":signed,"ports":ports,
       "requiresBackingGuard":a.require_backing_guard,"collectorHealth":a.collector_health}
    write_new(ctrl/"runtime.env",runtime_env)
    write_new(ctrl/"launcher.py",Path(__file__).read_bytes())
    write_new(ctrl/"state.json",json.dumps(c).encode())
    unit="erp-portable-"+install_id+".service"
    write_new(UNITS/unit,unit_text(c).encode(),0o644)
    run("systemctl","daemon-reload")
    if a.require_backing_guard:
        # The Windows startup task supplies a fresh host-volume observation
        # before the ERP service may start, even if systemd boots first.
        run("systemctl","enable",unit)
    else:
        run("systemctl","enable","--now",unit)
        run("systemctl","is-active",unit)
    print(install_id,flush=True)

def load_state(path):
    p=secure_path(path)
    require(p.parent.parent==CONTROL and p.name=="state.json" and re.fullmatch("[a-f0-9]{32}",p.parent.name),
            "Unknown runtime state file")
    controlled_dir(p.parent)
    c=json.loads(read_small(private_file(p)))
    require(type(c) is dict and c.get("schema")==1 and c.get("id")==p.parent.name,"Invalid runtime state identity")
    validate_manifest(c["manifest"])
    require(secure_path(c["storage"])==secure_path(c["mount"]["target"])/("erp-portable-"+c["id"]),"Unexpected storage root")
    return c,p

def main():
    p=argparse.ArgumentParser(description="Portable ERP Docker launcher. No raw disk formatting or existing data edits.")
    sub=p.add_subparsers(dest="mode",required=True)
    sub.add_parser("scan")
    add=sub.add_parser("install")
    for opt in ("mount","bundle","trusted-key","runtime-env"):
        add.add_argument("--"+opt,required=True)
    add.add_argument("--confirm",required=True)
    add.add_argument("--install-dependencies",action="store_true")
    add.add_argument("--host-port",type=int)
    add.add_argument("--container-port",type=int)
    add.add_argument("--require-backing-guard",action="store_true")
    add.add_argument("--collector-health",action="store_true")
    for name in ("run","guard"):
        s=sub.add_parser(name)
        s.add_argument("--state",type=Path,required=True)
        if name=="guard":
            s.add_argument("--backing-pressure",type=int,choices=range(101),metavar="PERCENT")
            s.add_argument("--backing-used-bytes",type=int)
            s.add_argument("--backing-total-bytes",type=int)
    a=p.parse_args()
    if a.mode=="scan": run("lsblk","--json","--output","NAME,TYPE,SIZE,FSTYPE,UUID,MOUNTPOINTS",quiet=False)
    elif a.mode=="install": install(a)
    else:
        c,state=load_state(a.state)
        if a.mode=="run": daemon(c,state)
        else:
            root,logs=volume_guard(c)
            backing=None
            if c.get("requiresBackingGuard",False):
                require(a.backing_pressure is not None and type(a.backing_used_bytes) is int and type(a.backing_total_bytes) is int
                        and 0<=a.backing_used_bytes<=a.backing_total_bytes<=2**53-1 and a.backing_total_bytes>0
                        and a.backing_used_bytes*100//a.backing_total_bytes==a.backing_pressure,
                        "A current Windows backing-volume sample with matching pressure and bytes is required")
                backing=(a.backing_total_bytes,a.backing_used_bytes)
                store_atomic(state.parent/"backing-guard.json",
                             {"boot":boot_id(),"seen":time.monotonic(),"percent":a.backing_pressure})
            removed=cleanup(c,root,logs,state,backing_pressure=a.backing_pressure or 0)
            publish_health(c,root,state,backing)
            print(json.dumps({"usedPercent":usage(root),"backingPercent":a.backing_pressure or 0,"launcherLogsRemoved":removed}))

if __name__=="__main__":
    try: main()
    except (OSError,ValueError,KeyError,subprocess.SubprocessError) as e:
        print(f"Installer refused or stopped: {e}",file=sys.stderr)
        raise SystemExit(1)
