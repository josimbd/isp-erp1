#!/usr/bin/env python3
"""Provision one dedicated storage key and validate its gated publisher input.

This helper only reads Cloudflare metadata. The existing publisher performs the
single Worker upload; an existing remote secret is always inherited unchanged.
"""
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import stat
import struct
import sys

KEY = "STORAGE_VAULT_ROOT_KEY"
ROOT_UID = 0
ROOT_FILE = Path("/etc/jupiter-oracle-deploy/storage-vault-secrets.json")
MAX_BYTES = 256


class VaultError(Exception):
    pass


def managed_systemd_acl(path, info, fd=None, directory=False):
    # Same exact v255 named-service ACL boundary as the existing host launcher.
    # Ordinary group-readable files/directories are never accepted.
    base = Path(os.environ.get("CREDENTIALS_DIRECTORY", "/"))
    allowed = {Path("/run/credentials") / name for name in
               ("jupiter-oracle-deploy.service", "jupiter-oracle-deploy-now.service")}
    permission = 5 if directory else 4
    mode = 0o550 if directory else 0o440
    uid = os.geteuid()
    expected_path = base if directory else base / "storage-vault-secrets"
    is_kind = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
    if (base not in allowed or path != expected_path or info.st_uid != 0 or uid == 0
            or not is_kind or stat.S_IMODE(info.st_mode) != mode):
        return False
    try:
        raw = os.getxattr(path, "system.posix_acl_access", follow_symlinks=False) if directory else os.getxattr(fd, "system.posix_acl_access")
    except OSError:
        return False
    undefined = 0xffffffff
    expected = struct.pack("<I" + "HHI" * 5, 2,
                           1, permission, undefined, 2, permission, uid,
                           4, 0, undefined, 16, permission, undefined,
                           32, 0, undefined)
    return raw == expected


def protected_parent(path, owner, credential=False):
    for directory in (path.parent, *path.parent.parents):
        info = directory.lstat()
        sticky = directory == Path("/tmp") and info.st_uid == 0 and info.st_mode & stat.S_ISVTX
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, owner)
                or info.st_mode & 0o022 and not sticky):
            raise VaultError("Storage vault directory is not protected")
        if directory == path.parent:
            modes = (0o500, 0o700) if credential else (0o700,)
            if stat.S_IMODE(info.st_mode) not in modes and not (credential and managed_systemd_acl(directory, info, directory=True)):
                raise VaultError("Storage vault directory must be private")


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise VaultError("Storage vault JSON has duplicate keys")
        result[key] = value
    return result


def validate_file(path, owner, credential=False):
    protected_parent(path, owner, credential)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        modes = (0o400, 0o600) if credential else (0o600,)
        owners = (0, owner) if credential else (owner,)
        private_mode = before.st_uid in owners and stat.S_IMODE(before.st_mode) in modes
        if credential and not private_mode:
            private_mode = managed_systemd_acl(path, before, fd)
        if (not stat.S_ISREG(before.st_mode) or not private_mode or before.st_nlink != 1
                or not 1 <= before.st_size <= MAX_BYTES):
            raise VaultError("Storage vault file ownership, mode or size is invalid")
        with os.fdopen(fd, "rb", closefd=False) as stream:
            raw = stream.read(MAX_BYTES + 1)
        after = os.fstat(fd)
        identity = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_nlink)
        if len(raw) != before.st_size or identity(before) != identity(after):
            raise VaultError("Storage vault file changed during validation")
        try:
            value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_pairs)
        except (ValueError, UnicodeError):
            raise VaultError("Storage vault JSON is invalid") from None
        if (type(value) is not dict or set(value) != {KEY} or type(value[KEY]) is not str
                or re.fullmatch(r"[a-fA-F0-9]{64}", value[KEY]) is None):
            raise VaultError("Storage vault JSON must contain only the dedicated 64-hex key")
    finally:
        os.close(fd)


def request(path, sql=None):
    # Reuse the trusted publisher's existing authenticated read client.
    client = runpy.run_path(str(Path(__file__).with_name("preflight.py")))["request"]
    return client(path, sql)


def binding_state(settings):
    if type(settings) is not dict or type(settings.get("bindings")) is not list:
        raise VaultError("Storage vault binding metadata is unavailable")
    entries = settings["bindings"]
    if any(type(entry) is not dict for entry in entries):
        raise VaultError("Storage vault binding metadata is invalid")
    matches = [entry for entry in entries if entry.get("name") == KEY]
    if not matches:
        return "absent"
    if len(matches) != 1 or matches[0].get("type") != "secret_text":
        raise VaultError("Storage vault binding must be a single secret")
    return "present"


def remote_state():
    return binding_state(request("/workers/scripts/isp-erp/settings"))


def verify_first_provision():
    settings = request("/workers/scripts/isp-erp/settings")
    if binding_state(settings) != "absent":
        raise VaultError("Storage vault appeared remotely; original key recovery is required")
    databases = [entry for entry in settings["bindings"] if entry.get("name") == "DB"]
    if (len(databases) != 1 or databases[0].get("type") != "d1"
            or not re.fullmatch(r"[a-f0-9-]{36}", databases[0].get("id", ""))):
        raise VaultError("Storage vault database binding is unverified")
    result = request("/d1/database/" + databases[0]["id"] + "/query",
                     "SELECT EXISTS(SELECT 1 FROM settings WHERE key GLOB 'storage.provider.credentials.v1.*') AS present")
    if (type(result) is not list or len(result) != 1 or type(result[0]) is not dict
            or result[0].get("success") is not True):
        raise VaultError("Storage vault first use is unverified; recover the original key")
    rows = result[0].get("results")
    if (type(rows) is not list or len(rows) != 1 or type(rows[0]) is not dict
            or set(rows[0]) != {"present"} or type(rows[0]["present"]) is not int or rows[0]["present"] != 0):
        raise VaultError("Storage vault first use is unverified; recover the original key")


def provision(path, state):
    if state not in ("absent", "present"):
        raise VaultError("Storage vault remote state is unverified")
    try:
        validate_file(path, ROOT_UID)
        return  # Preserve the original bytes. Never regenerate or rotate a key.
    except FileNotFoundError:
        protected_parent(path, ROOT_UID)
    if state == "present":
        raise VaultError("Storage vault already exists remotely; recover the original local file")
    verify_first_provision()
    raw = (json.dumps({KEY: secrets.token_hex(32)}, separators=(",", ":")) + "\n").encode("ascii")
    # No-clobber creation also rejects a concurrent installer or symlink.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    validate_file(path, ROOT_UID)


def publish_mode(path, config, state):
    validate_file(path, os.geteuid(), credential=True)
    cfg = json.loads(config.read_text())
    def shadows(value):
        if type(value) is dict:
            return KEY in value or value.get("name") == KEY or value.get("binding") == KEY or any(shadows(item) for item in value.values())
        return type(value) is list and any(shadows(item) for item in value)
    if shadows(cfg):
        raise VaultError("Built configuration must not shadow the storage vault secret")
    if state not in ("absent", "present"):
        raise VaultError("Storage vault remote state is unverified")
    # Names-only metadata cannot prove local/remote key equality. Preserve the
    # remote key by omitting it from the upload whenever it already exists.
    if state == "absent":
        # A retained local file is not proof that it encrypted existing rows.
        # Missing remote keys with saved ciphertext require explicit recovery.
        verify_first_provision()
        return "upload"
    return "preserve"


def main():
    args = sys.argv[1:]
    if args == ["provision"]:
        if os.geteuid() != 0:
            raise VaultError("Storage vault provisioning requires the trusted root installer")
        provision(ROOT_FILE, remote_state())
    elif len(args) == 3 and args[0] == "check":
        credential = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "storage-vault-secrets"
        if Path(args[1]) != credential:
            raise VaultError("Storage vault must use the systemd credential directly")
        print(publish_mode(credential, Path(args[2]), remote_state()))
    elif args == ["verify"]:
        if remote_state() != "present":
            raise VaultError("Published Worker is missing its storage vault secret")
    else:
        raise VaultError("Invalid storage vault helper invocation")


if __name__ == "__main__":
    try:
        main()
    except VaultError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        # Never include file contents, provider responses or credential values.
        print("Storage vault verification failed", file=sys.stderr)
        sys.exit(1)
