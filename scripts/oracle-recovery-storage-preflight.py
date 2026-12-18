#!/usr/bin/env python3
"""Read-only preflight for a dedicated Oracle recovery directory; never enrolls or restores."""
import argparse
import json
import os
from pathlib import PurePosixPath
import stat
import sys


DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
GIB = 1024 ** 3


class Blocked(Exception):
    pass


def mount_id(fd):
    with open(f"/proc/self/fdinfo/{fd}", encoding="ascii") as info:
        for line in info:
            if line.startswith("mnt_id:"):
                return int(line.split()[1])
    raise Blocked("mount-identity-unavailable")


def is_full_mount(identity):
    with open("/proc/self/mountinfo", encoding="utf-8") as table:
        for line in table:
            fields = line.split()
            if int(fields[0]) == identity:
                return fields[3] == "/"
    return False


def open_absolute_dir(path):
    fd = os.open("/", DIR)
    try:
        for name in path.parts[1:]:
            child = os.open(name, DIR, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def preflight(storage_root, required_bytes, *, mount_identity=mount_id, full_mount=is_full_mount):
    uid = os.geteuid()
    if uid == 0:
        raise Blocked("run-as-dedicated-non-root-recovery-operator")
    base = PurePosixPath(storage_root)
    if base.anchor != "/" or len(base.parts) < 3 or ".." in base.parts:
        raise Blocked("invalid-storage-root")
    parent = open_absolute_dir(base.parent)
    try:
        root = os.open(base.name, DIR, dir_fd=parent)
        try:
            root_mount = mount_identity(root)
            if root_mount == mount_identity(parent):
                raise Blocked("expected-data-volume-not-mounted-at-storage-root")
            if not full_mount(root_mount):
                raise Blocked("storage-root-mount-not-verifiable-as-volume-root")
            recovery = os.open("recovery-sandbox", DIR, dir_fd=root)
            try:
                if mount_identity(recovery) != root_mount:
                    raise Blocked("unexpected-recovery-submount")
                details = os.fstat(recovery)
                if details.st_uid != uid or stat.S_IMODE(details.st_mode) != 0o700:
                    raise Blocked("recovery-directory-must-be-operator-owned-mode-0700")
                disk = os.fstatvfs(recovery)
                if disk.f_flag & os.ST_RDONLY:
                    raise Blocked("recovery-volume-is-read-only")
                budget = disk.f_bavail * disk.f_frsize
                free_inodes = disk.f_favail
                used = (disk.f_blocks - disk.f_bfree) * disk.f_frsize
                available_capacity = used + budget
                # The test may not trigger the configured 85% disk warning.
                if (budget < required_bytes + GIB or free_inodes < 32 or
                        (used + required_bytes) * 100 >= available_capacity * 85):
                    raise Blocked("insufficient-recovery-headroom")
                return {"result": "preflight-pass", "available_bytes": budget,
                        "available_inodes": free_inodes,
                        "projected_used_percent": round(100 * (used + required_bytes) /
                                                        available_capacity, 2),
                        "private_owner_mode": "0700", "same_data_volume": True,
                        "independent_failure_domain": False, "writes": 0}
            finally:
                os.close(recovery)
        finally:
            os.close(root)
    finally:
        os.close(parent)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--storage-root", required=True, help="existing dedicated data mount, not its child")
    parser.add_argument("--required-bytes", required=True, type=int,
                        help="bounded estimate inclusive of download and expanded recovery footprint")
    args = parser.parse_args()
    if not 0 < args.required_bytes <= GIB:
        parser.error("synthetic drill requires 1 byte to 1 GiB of declared footprint")
    try:
        report = preflight(args.storage_root, args.required_bytes)
    except (Blocked, OSError) as exc:
        reason = str(exc) if isinstance(exc, Blocked) else f"directory-or-mount-check-errno-{exc.errno}"
        print(json.dumps({"result": "blocked", "reason": reason, "writes": 0}))
        return 2
    print(json.dumps(report))
    return 0


if __name__ == "__main__":
    sys.exit(main())
