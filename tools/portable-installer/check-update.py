#!/usr/bin/env python3
"""Read-only admission of a staged, signed portable release; never an activator."""
import argparse
import hashlib
import json
import platform
import re
import runpy
import subprocess
import sys
import tarfile
import time
from pathlib import Path

from launcher import DIGEST, assert_untagged_archive, read_small, require, sha_file, validate_manifest

RELEASE = {"schema", "kind", "tenant", "node", "channel", "architecture", "version", "fromVersion",
           "dataContract", "notBefore", "notAfter", "canaryBasisPoints", "runtime"}
POLICY = {"schema", "tenant", "node", "channel", "installedVersion", "dataContract", "paused",
          "productionManaged", "backupReceipt"}


def strict_json(raw):
    def unique(pairs):
        result = {}
        for k, v in pairs:
            require(k not in result, "Duplicate JSON property")
            result[k] = v
        return result
    return json.loads(raw, object_pairs_hook=unique)


def exact(value, keys, description):
    require(type(value) is dict and set(value) == keys, "Invalid " + description)


def checked_version(value):
    require(type(value) is str and re.fullmatch(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", value),
            "Only unambiguous three-part stable release versions are admitted")
    return tuple(map(int, value.split(".")))


def one(value, pattern):
    return type(value) is str and re.fullmatch(pattern, value) is not None


def admit(release, policy, now, machine):
    rollback = type(release) is dict and "rollbackRuntime" in release
    exact(release, RELEASE | ({"rollbackRuntime"} if rollback else set()), "signed release manifest")
    exact(policy, POLICY | ({"installedImageId"} if rollback else set()), "local policy")
    require(type(release["schema"]) is int and release["schema"] == 1 and
            type(policy["schema"]) is int and policy["schema"] == 1 and
            release["kind"] == "portable-erp-update", "Unrecognized policy or release kind")
    require(type(policy["paused"]) is bool and not policy["paused"], "Update policy paused or invalid")
    require(type(policy["productionManaged"]) is bool and not policy["productionManaged"],
            "Production-managed systems must use the existing owner approval gate")
    for key, pattern in {"tenant": r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?",
                         "node": r"[0-9a-f]{32}", "channel": r"[a-z][a-z0-9-]{0,31}",
                         "dataContract": r"[a-z][a-z0-9-]{0,47}"}.items():
        require(one(policy[key], pattern) and release[key] == policy[key], "Release target / compatibility mismatch")
    arch = {"aarch64": "arm64", "x86_64": "amd64"}.get(machine)
    require(arch is not None and release["architecture"] == arch, "Unsupported host or release architecture")
    current = checked_version(policy["installedVersion"])
    require(checked_version(release["fromVersion"]) == current and
            checked_version(release["version"]) > current, "Release is not an exact-base upgrade")
    start, end = release["notBefore"], release["notAfter"]
    require(type(start) is int and type(end) is int and 0 < start <= now < end
            and end - start <= 7 * 86400, "Release is not within a bounded signed rollout window")
    bp = release["canaryBasisPoints"]
    require(type(bp) is int and 0 < bp <= 10000, "Rollout is disabled or invalid")
    digest = hashlib.sha256(("erp-portable-canary-v1\n"+policy["tenant"]+"\n"+policy["node"]).encode()).digest()
    require(int.from_bytes(digest[:8], "big") % 10000 < bp, "Local node is outside the signed canary")
    receipt = policy["backupReceipt"]
    exact(receipt, {"tenant","node","version","verifiedAt","ciphertextSha256","encrypted","restoreQualified"}, "trusted backup receipt")
    require(all(receipt[k] == policy[k] for k in ("tenant","node")) and receipt["version"] == policy["installedVersion"]
            and receipt["encrypted"] is True and receipt["restoreQualified"] is True
            and type(receipt["verifiedAt"]) is int and 0 <= now - receipt["verifiedAt"] <= 3600
            and one(receipt["ciphertextSha256"], DIGEST), "A recent compatible encrypted restore-qualified backup is required")
    update = validate_manifest(release["runtime"])
    if rollback:
        prior = validate_manifest(release["rollbackRuntime"])
        require(prior["imageId"] == policy["installedImageId"] and prior["imageId"] != update["imageId"],
                "Rollback archive must match the independently recorded installed image")
        require((prior["uid"],prior["gid"]) == (update["uid"],update["gid"]),
                "Portable updates cannot change persistent storage identity")
    return update


def verify(bundle, key, policy_file, backup, now, machine, require_rollback=False, *, local_update_state=None):
    raw = read_small(bundle / "update.json")
    # Key comes from independent operator trust provisioning, never the bundle.
    subprocess.run(["openssl","dgst","-sha256","-verify",str(key),"-signature",str(bundle / "update.sig")],
                   input=raw,stdout=subprocess.DEVNULL,check=True)
    release = strict_json(raw)
    policy = strict_json(read_small(policy_file))
    manifest = admit(release, policy, now, machine)
    require(backup.is_file() and backup.stat().st_size > 0 and sha_file(backup) == policy["backupReceipt"]["ciphertextSha256"],
            "Encrypted backup bytes differ from the trusted receipt")
    verify_image(bundle / "image.tar",manifest,release["architecture"])
    result = {"status":"staged-verification-only","version":release["version"],
              "activationAuthorized":False,"automaticRollbackVerified":False}
    if require_rollback or "rollbackRuntime" in release:
        require("rollbackRuntime" in release,"Signed rollback artifact metadata required")
        verify_image(bundle / "rollback-image.tar",release["rollbackRuntime"],release["architecture"])
        result["rollbackArtifactVerified"] = True
    if local_update_state is not None:
        transaction = runpy.run_path(str(Path(__file__).with_name("update-transaction.py")))
        result["retryDisposition"] = transaction["retry_disposition"](local_update_state,manifest["imageId"])
    return result


def verify_image(archive,manifest,architecture):
    # Read-only evidence, not a reusable authorization. Any eventual activator
    # must pin a private immutable copy and re-verify at execution time.
    require(archive.is_file() and not archive.is_symlink()
            and sha_file(archive) == manifest["archiveSha256"],"Image checksum mismatch")
    assert_untagged_archive(archive, manifest["imageId"])
    with tarfile.open(archive, "r:") as tf:
        with tf.extractfile(tf.getmember("manifest.json")) as f:
            config_name = strict_json(f.read(65537))[0]["Config"]
        with tf.extractfile(tf.getmember(config_name)) as f:
            config = strict_json(f.read(65537))
    require(config.get("os") == "linux" and config.get("architecture") == architecture,
            "Image config conflicts with signed platform")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for name in ("bundle","trusted-key","local-policy","encrypted-backup"):
        p.add_argument("--"+name,required=True,type=Path)
    p.add_argument("--require-rollback",action="store_true")
    p.add_argument("--local-update-state",type=Path,help="Read-only retry check against trusted private journal")
    a = p.parse_args()
    try:
        inspected = verify(a.bundle,a.trusted_key,a.local_policy,a.encrypted_backup,
                           int(time.time()),platform.machine(),a.require_rollback,
                           local_update_state=a.local_update_state)
        print(json.dumps(inspected))
        if inspected.get("retryDisposition") in ("pending-recovery","rejected-image"):
            sys.exit(2)
    except (OSError,ValueError,KeyError,TypeError,IndexError,AttributeError,tarfile.TarError,subprocess.SubprocessError):
        # No internal file location, tenant, license/token or key material in shared logs.
        print("Portable update refused; verify signature, target, schedule, version, pause, backup and artifact.",file=sys.stderr)
        sys.exit(1)
