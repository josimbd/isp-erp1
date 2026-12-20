#!/usr/bin/env python3
"""V2-only first enrollment. Never rotates an existing remote or local secret."""
import json, os, re, secrets, stat, struct, sys
from pathlib import Path
import runpy

KEYS=("BKASH_V2_CREDENTIAL_VAULT_KEY","BKASH_V2_TOKEN_ENCRYPTION_KEY")
ROOT=Path("/etc/jupiter-oracle-deploy/bkash-v2-secrets.json")
STORAGE="STORAGE_VAULT_ROOT_KEY"
def fail(message): raise ValueError(message)
def decode(raw, keys):
    def pairs(items):
        out={}
        for k,v in items:
            if k in out: fail("Duplicate secret key")
            out[k]=v
        return out
    v=json.loads(raw,object_pairs_hook=pairs)
    if type(v) is not dict or set(v)!=set(keys) or any(type(x) is not str or not re.fullmatch(r"[a-fA-F0-9]{64}",x) for x in v.values()) or len(set(v.values()))!=len(v):
        fail("Invalid V2-only secret file")
    return v
def read_private(path,keys,credential=False):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        i=os.fstat(fd); mode=stat.S_IMODE(i.st_mode)
        valid=i.st_uid in ((0,os.geteuid()) if credential else (os.geteuid(),)) and mode in ((0o400,0o600) if credential else (0o600,))
        if credential and not valid and i.st_uid==0 and mode==0o440 and os.geteuid()!=0:
            expected=struct.pack("<I"+"HHI"*5,2,1,4,0xffffffff,2,4,os.geteuid(),4,0,0xffffffff,16,4,0xffffffff,32,0,0xffffffff)
            valid=os.getxattr(fd,"system.posix_acl_access")==expected
        if not valid or not stat.S_ISREG(i.st_mode) or i.st_nlink!=1 or not 1<=i.st_size<=512: fail("Secret file permissions invalid")
        raw=os.read(fd,513)
        j=os.fstat(fd)
        if len(raw)!=i.st_size or (i.st_dev,i.st_ino,i.st_size,i.st_mtime_ns,i.st_ctime_ns)!=(j.st_dev,j.st_ino,j.st_size,j.st_mtime_ns,j.st_ctime_ns): fail("Secret file changed")
        return decode(raw,keys)
    finally: os.close(fd)
def request(path,sql=None):
    return runpy.run_path(str(Path(__file__).with_name("preflight.py")))["request"](path,sql)
def present(settings):
    entries=settings.get("bindings")
    if not isinstance(entries,list): fail("Missing binding metadata")
    states=[]
    for key in KEYS:
        matches=[b for b in entries if b.get("name")==key]
        if len(matches)>1 or matches and matches[0].get("type")!="secret_text": fail("Invalid V2 binding")
        states.append(bool(matches))
    if states[0]!=states[1]: fail("Incomplete V2 secrets; recover original keys")
    return states[0]
def settings(): return request("/workers/scripts/isp-erp/settings")
def fresh(s):
    ids=[b.get("id") for b in s["bindings"] if b.get("name")=="DB" and b.get("type")=="d1"]
    if len(ids)!=1 or not re.fullmatch(r"[a-f0-9-]{36}",ids[0] or ""): fail("Invalid DB binding")
    path="/d1/database/"+ids[0]+"/query"
    rows=request(path,"SELECT name FROM sqlite_schema WHERE type='table' AND name IN('bkash_v2_token','bkash_v2_credential_vault')")
    if len(rows)!=1 or rows[0].get("success") is not True or not isinstance(rows[0].get("results"),list): fail("V2 schema read failed")
    for row in rows[0]["results"]:
        name=row["name"]
        if name not in ("bkash_v2_token","bkash_v2_credential_vault"): fail("Unexpected V2 schema")
        found=request(path,"SELECT EXISTS(SELECT 1 FROM "+name+") AS present")
        if len(found)!=1 or found[0].get("success") is not True or found[0].get("results")!=[{"present":0}]:
            fail("Existing V2 records; recover original secrets")
def write_exclusive(path,data):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,"w") as f:
        os.fchmod(f.fileno(),0o600); json.dump(data,f,separators=(",",":")); f.write("\n"); f.flush(); os.fsync(f.fileno())
def provision():
    if os.geteuid()!=0 or ROOT.parent.is_symlink() or stat.S_IMODE(ROOT.parent.stat().st_mode)!=0o700 or ROOT.parent.stat().st_uid!=0: fail("Root installer required")
    s=settings()
    try: read_private(ROOT,KEYS); return
    except FileNotFoundError: pass
    if present(s): fail("Recover existing V2 secrets")
    fresh(s)
    write_exclusive(ROOT,{k:secrets.token_hex(32) for k in KEYS})
    d=os.open(ROOT.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try: os.fsync(d)
    finally: os.close(d)
def shadow(obj):
    if isinstance(obj,dict): return any(k in obj or obj.get("name")==k or obj.get("binding")==k for k in KEYS) or any(shadow(x) for x in obj.values())
    if isinstance(obj,list): return any(shadow(x) for x in obj)
    return False
def check(config):
    cfg=json.loads(config.read_text())
    if shadow(cfg): fail("V2 key shadowed in deployment config")
    if cfg.get("vars",{}).get("BKASH_V2_ENABLED")!="true": return {}
    base=Path(os.environ["CREDENTIALS_DIRECTORY"])
    if base not in {Path("/run/credentials/jupiter-oracle-deploy.service"),Path("/run/credentials/jupiter-oracle-deploy-now.service")}: fail("Use canonical publisher credential")
    v=read_private(base/"bkash-v2-secrets",KEYS,True)
    s=settings()
    if present(s): return {}
    fresh(s)
    return v
def main():
    args=sys.argv[1:]
    if args==["provision"]: provision()
    elif len(args)==2 and args[0]=="check": check(Path(args[1]))
    elif len(args)==4 and args[0]=="prepare":
        v=check(Path(args[1]))
        if args[3]=="upload" and not v:
            print("storage"); return
        if args[3]=="upload":
            storage=read_private(Path(os.environ["CREDENTIALS_DIRECTORY"])/"storage-vault-secrets",(STORAGE,),True)
            v={**storage,**v}
        elif args[3]!="preserve": fail("Invalid storage publish mode")
        if v: write_exclusive(Path(args[2]),v); print("upload")
        else: print("preserve")
    elif args==["verify"]:
        s=settings()
        if any(b.get("name")=="BKASH_V2_ENABLED" and b.get("text")=="true" for b in s["bindings"]) and not present(s):
            fail("Published V2 secret metadata missing")
    else: fail("Invalid invocation")
if __name__=="__main__":
    try: main()
    except Exception:
        print("V2 secret provisioning or verification blocked; preserve existing credentials and check recovery prerequisites.",file=sys.stderr); sys.exit(1)
