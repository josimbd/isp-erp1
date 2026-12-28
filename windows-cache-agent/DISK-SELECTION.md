# Local and ERP disk selection — review boundary

The agent discovers mounted fixed local volumes via fixed, read-only native
commands (Windows PowerShell Get-Volume/Get-Partition/Get-Disk with verified
media metadata; Linux lsblk JSON + findmnt JSON + local df). Network/remote
filesystems and unsupported/unmounted volumes without measured capacity are
omitted. System/boot volumes and other volumes on the same observed physical
system disk are not selectable. Unknown/unverified volumes are never assumed
SSD/HDD or writable. Native failures are unknown, not zero-sized drives.

Observed inventory (up to 32) includes scoped opaque 64-hex disk ID, label,
local mount, measured total/free bytes, SSD/HDD/UNKNOWN, system and selectable
flags. No raw serial, UUID, stage key or filesystem credentials are included.
Suspicious identifying text is suppressed. Heartbeat inventory is optional;
unknown discovery omits the field; an observed empty array is not unknown.
The native scan is cached for 60s; local selection revalidates a fresh scan.

The authenticated local dashboard and /api/local-stats expose inventory and a
multi-select desired list. A same-origin, CSRF-protected save accepts only
opaque IDs from the current selectable inventory. It writes desired-disks.json
separately with PLANNED_NOT_APPLIED status. No path from a browser is accepted.
System and unverified/unavailable IDs are rejected. A previously saved stale
ID remains visible as unavailable, rather than silently applied or replaced.
The ERP may return its own central desired selection (unverified metadata);
it is displayed independently of the local plan and never auto-applied.

If an older ERP explicitly reports the optional disk inventory schema absent,
the agent retries a separate base heartbeat without inventory. Ambiguous
responses preserve the exact pending request ID/body. The cache storage root,
licensed policy behavior and BYPASS traffic remain unchanged. No mounting,
directory creation, migration, deletion, engine install or Nginx reload is
implemented by the selector. Real Windows native command/ACL acceptance and
Ubuntu physical disk acceptance remain separate review gates.

Fixture tests: node --test disk-inventory.test.mjs (mock native command
outputs, synthetic temp files and local HTTP only).
