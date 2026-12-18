"""Bounded Linux host sensors shared by the ERP polling services."""
from pathlib import Path
import shutil
import time


def host_health(proc=Path("/proc"), disk_root="/", pause=time.sleep, disk=shutil.disk_usage, capacity=None):
    """Report only measured host counters. An unavailable sensor stays absent."""
    def cpu():
        with (proc / "stat").open(encoding="ascii") as handle:
            fields = handle.readline(512).split()
        if fields[:1] != ["cpu"] or len(fields) < 5:
            raise ValueError("cpu counters unavailable")
        # guest and guest_nice are already included in user and nice.
        counts = [int(n) for n in fields[1:9]]
        return sum(counts), sum(counts[3:5])

    metrics = {}
    try:
        before, idle_before = cpu()
        pause(0.2)
        after, idle_after = cpu()
        elapsed, idle = after - before, idle_after - idle_before
        if elapsed > 0 and 0 <= idle <= elapsed:
            metrics["cpu_percent"] = round(100 * (elapsed - idle) / elapsed, 1)
    except (OSError, ValueError):
        pass
    try:
        memory = {}
        with (proc / "meminfo").open(encoding="ascii") as handle:
            for line in handle:
                fields = line.split()
                if len(fields) == 3 and fields[0] in ("MemTotal:", "MemAvailable:") and fields[2] == "kB":
                    memory[fields[0]] = int(fields[1])
        total, available = memory["MemTotal:"], memory["MemAvailable:"]
        if total > 0 and 0 <= available <= total:
            metrics["ram_percent"] = round(100 * (total - available) / total, 1)
            if capacity is not None and total * 1024 <= (1 << 53) - 1:
                capacity.update(ram_total_bytes=total * 1024, ram_used_bytes=(total - available) * 1024)
    except (OSError, KeyError, ValueError):
        pass
    try:
        usage = disk(disk_root)
        if usage.total > 0 and 0 <= usage.used <= usage.total:
            metrics["disk_percent"] = round(100 * usage.used / usage.total, 1)
            if capacity is not None and usage.total <= (1 << 53) - 1:
                capacity.update(root_disk_total_bytes=usage.total, root_disk_used_bytes=usage.used)
    except OSError:
        pass
    try:
        with (proc / "uptime").open(encoding="ascii") as handle:
            seconds = int(float(handle.readline(128).split()[0]))
        if 0 <= seconds <= 2**32 - 1:
            metrics["uptime_seconds"] = seconds
    except (OSError, ValueError, IndexError, OverflowError):
        pass
    return metrics
