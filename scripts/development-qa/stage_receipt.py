#!/usr/bin/env python3
"""Owner-run Ed25519 stager for the read-only development receipt lane."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import tempfile
import time

KEY=Path("/etc/jupiter-development-qa-signer/receipt-ed25519.pem")
STAGE=Path("/var/lib/jupiter-development-qa-receiver")
NAME="receipt.json"
PREFIX=b"jupiter-dev-qa-receipt-v1\n"
ED25519_SPKI=bytes.fromhex("302a300506032b6570032100")
NOFOLLOW=os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC
CASES={"billing-date-modes","pop-security"}
STATUSES={"Pending","PASS","FAIL","Not Applicable"}


def unique_object(items):
    result={}
    for key,value in items:
        if key in result:
            raise ValueError("Duplicate receipt field")
        result[key]=value
    return result


def validate(raw,tenant,installation,candidate,now):
    if not 0<len(raw)<=4096:
        raise ValueError("Invalid receipt size")
    item=json.loads(raw.decode("utf-8"),object_pairs_hook=unique_object)
    if (not isinstance(item,dict) or set(item)-{"development_plan"}!={"lane","tenant","installation","candidate","attempt","observed_at_ms","checks"}
        or item["lane"]!="development-only" or item["tenant"]!=tenant or item["installation"]!=installation
        or not isinstance(item["candidate"],str) or not re.fullmatch(r"[0-9a-f]{40}",item["candidate"])
        or (candidate is not None and item["candidate"]!=candidate)
        or type(item["attempt"]) is not int or not 1<=item["attempt"]<=128
        or type(item["observed_at_ms"]) is not int or not 0<item["observed_at_ms"]<=now
        or (candidate is not None and now-item["observed_at_ms"]>7*86400000)
        or not isinstance(item["checks"],list) or len(item["checks"])!=len(CASES)):
        raise ValueError("Invalid scoped development receipt")
    seen=set()
    for row in item["checks"]:
        if not isinstance(row,dict) or not isinstance(row.get("id"),str) or row["id"] not in CASES-seen:
            raise ValueError("Unknown or duplicate development check")
        seen.add(row["id"])
        result=row.get("status")
        if result=="Reused Evidence":
            if (set(row)!={"id","status","evidence_attempt"} or type(row["evidence_attempt"]) is not int
                or not 1<=row["evidence_attempt"]<item["attempt"]):
                raise ValueError("Invalid reuse lineage")
        elif set(row)!={"id","status"} or not isinstance(result,str) or result not in STATUSES:
            raise ValueError("Invalid development status")
    if "development_plan" in item:
        plan=item["development_plan"]
        if (not isinstance(plan,dict) or set(plan)!={"mode","base_sha","module"} or
            plan["mode"] not in ("smart","quick","module") or not isinstance(plan["base_sha"],str) or
            not re.fullmatch(r"[0-9a-f]{40}",plan["base_sha"]) or plan["base_sha"]==item["candidate"]):
            raise ValueError("Invalid scoped development plan")
        selected={row["id"] for row in item["checks"] if row["status"]!="Not Applicable"}
        field=plan["module"]
        expected={"billing-date-modes":"billing-date-modes","pop-security-smoke":"pop-security"}
        if not selected or (plan["mode"]=="module" and
            (not isinstance(field,str) or field not in expected or selected!={expected[field]})) or (
            plan["mode"]!="module" and field is not None):
            raise ValueError("Invalid scoped development plan selection")
    return item


def openssl(args, fds):
    return subprocess.run(["/usr/bin/openssl",*args],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,check=True,timeout=5,pass_fds=tuple(fds),
        env={"PATH":"/usr/bin:/bin","LANG":"C","OPENSSL_CONF":"/dev/null"}).stdout


def fd_path(fd):
    return f"/proc/self/fd/{fd}"


@contextlib.contextmanager
def buffer_fd(contents):
    with tempfile.TemporaryFile() as handle:
        handle.write(contents)
        handle.flush()
        handle.seek(0)
        yield handle.fileno()


def match_key(fd,pin):
    public=openssl(["pkey","-in",fd_path(fd),"-passin","pass:","-pubout","-outform","DER"],[fd])
    if public!=ED25519_SPKI+bytes.fromhex(pin):
        raise ValueError("Signing key does not match the pinned Ed25519 key")
    return public


def compute_signature(fd,raw):
    with buffer_fd(PREFIX+raw) as message:
        sig=openssl(["pkeyutl","-sign","-rawin","-inkey",fd_path(fd),"-passin","pass:","-in",fd_path(message)],
                    [fd,message])
    if len(sig)!=64:
        raise ValueError("Unexpected Ed25519 signature size")
    return sig


def verify_previous(raw,signature,public):
    with buffer_fd(public) as key, buffer_fd(PREFIX+raw) as message, buffer_fd(signature) as sig:
        openssl(["pkeyutl","-verify","-rawin","-pubin","-keyform","DER","-inkey",fd_path(key),
                  "-in",fd_path(message),"-sigfile",fd_path(sig)],[key,message,sig])


def read_previous(directory,uid,gid,tenant,installation,now,public):
    try:
        fd=os.open(NAME,os.O_RDONLY|NOFOLLOW,dir_fd=directory)
    except FileNotFoundError:
        return None
    with os.fdopen(fd,"rb") as handle:
        meta=os.fstat(handle.fileno())
        if (not stat.S_ISREG(meta.st_mode) or meta.st_uid!=uid or meta.st_gid!=gid or meta.st_nlink!=1
            or stat.S_IMODE(meta.st_mode)!=0o640 or not 0<meta.st_size<=8192):
            raise ValueError("Existing staged receipt needs owner review")
        prior=json.loads(handle.read(8193),object_pairs_hook=unique_object)
    if (not isinstance(prior,dict) or set(prior)!={"payload","signature"} or not isinstance(prior["payload"],str)
        or not isinstance(prior["signature"],str) or not re.fullmatch(r"[0-9a-f]{128}",prior["signature"])):
        raise ValueError("Existing staged receipt is malformed")
    raw=prior["payload"].encode("utf-8")
    item=validate(raw,tenant,installation,None,now)
    verify_previous(raw,bytes.fromhex(prior["signature"]),public)
    return raw,item


def stage(raw,tenant,installation,candidate,pin,key_path,stage_path,*,uid,now):
    if any(not isinstance(scope,str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}",scope)
           for scope in (tenant,installation)) or not re.fullmatch(r"[0-9a-f]{64}",pin):
        raise ValueError("Invalid scope or Ed25519 pin")
    item=validate(raw,tenant,installation,candidate,now)
    sha=hashlib.sha256(raw).hexdigest()
    with contextlib.ExitStack() as close:
        directory=os.open(stage_path,os.O_RDONLY|os.O_DIRECTORY|NOFOLLOW)
        close.callback(os.close,directory)
        meta=os.fstat(directory)
        if meta.st_uid!=uid or meta.st_mode&0o027 or not meta.st_mode&stat.S_ISGID:
            raise ValueError("Unsafe staged directory ownership or mode")
        key=os.open(key_path,os.O_RDONLY|NOFOLLOW)
        close.callback(os.close,key)
        key_meta=os.fstat(key)
        if (not stat.S_ISREG(key_meta.st_mode) or key_meta.st_uid!=uid or key_meta.st_nlink!=1
            or stat.S_IMODE(key_meta.st_mode)!=0o600 or not 0<key_meta.st_size<=16384):
            raise ValueError("Unsafe signing key ownership or mode")
        public=match_key(key,pin)
        lock=os.open(".development-receipt.lock",os.O_RDWR|os.O_CREAT|NOFOLLOW,0o600,dir_fd=directory)
        close.callback(os.close,lock)
        lock_meta=os.fstat(lock)
        if (not stat.S_ISREG(lock_meta.st_mode) or lock_meta.st_uid!=uid or lock_meta.st_nlink!=1
            or stat.S_IMODE(lock_meta.st_mode)!=0o600):
            raise ValueError("Unsafe signing lock ownership or mode")
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        prior=read_previous(directory,uid,meta.st_gid,tenant,installation,now,public)
        if prior and prior[0]==raw:
            return {"status":"unchanged","candidate":candidate,"sha256":sha,"lane":"development-only"}
        if prior and (prior[1]["observed_at_ms"]>=item["observed_at_ms"] or
                      (prior[1]["candidate"]==candidate and (prior[1]["attempt"]>item["attempt"] or
                       ("development_plan" in prior[1] and prior[1]["development_plan"]!=item.get("development_plan"))))):
            raise ValueError("Older or conflicting development receipt")
        signature=compute_signature(key,raw)
        body=json.dumps({"payload":raw.decode("utf-8"),"signature":signature.hex()},ensure_ascii=True,
                        separators=(",",":")).encode("ascii")
        if len(body)>8192:
            raise ValueError("Serialized receipt exceeds receiver limit")
        part=".receipt-"+secrets.token_hex(12)+".tmp"
        fd=os.open(part,os.O_WRONLY|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o600,dir_fd=directory)
        try:
            with os.fdopen(fd,"wb") as handle:
                os.fchmod(handle.fileno(),0o640)
                handle.write(body)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(part,NAME,src_dir_fd=directory,dst_dir_fd=directory)
            os.fsync(directory)
        finally:
            try:
                os.unlink(part,dir_fd=directory)
            except FileNotFoundError:
                pass
    return {"status":"staged","candidate":candidate,"sha256":sha,"lane":"development-only"}


def main():
    parser=argparse.ArgumentParser(description="Stage only a signed read-only development QA receipt")
    for name in ("tenant","installation","candidate","public_key_pin"):
        parser.add_argument(name)
    args=parser.parse_args()
    if os.geteuid()!=0 or not re.fullmatch(r"[0-9a-f]{40}",args.candidate):
        return 1
    os.umask(0o077)
    try:
        raw=sys.stdin.buffer.read(4098)
        if raw.endswith(b"\n"):
            raw=raw[:-1]
        result=stage(raw,args.tenant,args.installation,args.candidate,args.public_key_pin,KEY,STAGE,
                     uid=0,now=time.time_ns()//1000000)
        print(json.dumps(result))
        return 0
    except (OSError,ValueError,subprocess.SubprocessError,UnicodeError):
        print("Development receipt was not staged. Inspect scope, key, freshness, lock and directory permissions.",file=sys.stderr)
        return 1


if __name__=="__main__":
    raise SystemExit(main())
