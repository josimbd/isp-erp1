# Windows Cache Agent — review-only package

This is the independent, zero-dependency local control/telemetry agent for a licensed ERP cache node. It does **not** contain a cache engine, proxy, DNS resolver, prefill downloader, HTTPS interception, traffic forwarding or MikroTik configuration writer. Traffic remains in **BYPASS** even with a valid license; no HIT can be claimed before an independently tested engine reports real measurements. The package is not yet tested on a physical Windows host and must not be treated as an installed production service.

## Prerequisites and safe installation

- Windows PowerShell 5.1+ or PowerShell 7 and an already installed Node.js ≥22. Node.js is not automatically downloaded/installed. Obtain and approve the runtime separately if missing, using the official Node.js distribution.
- Register the cache node in the ERP, obtain its authorized node token from the ERP, and choose a new dedicated local folder on the intended storage drive. Do not paste a token into a command, URL, shared log or chat.
- Review the installer first. It creates **new** restricted directories only. It refuses existing data/cache paths, drive roots, network paths and linked ancestors, prompts for confirmation, accepts the ERP token with a hidden prompt and generates a separate random dashboard password. It does not install software, modify firewall/network settings, register a service/task or start an agent.

PowerShell (same non-elevated Windows user who will run it):

```powershell
# Replace these placeholders with your ERP origin, new cache folder (port automatically selected unless specified).
.\install.ps1 -ErpOrigin '<ERP HTTPS origin>' -CacheRoot '<new absolute local folder>' -Confirm
# The installer prints the actual local start command and dashboard address.
```

The ERP sync token and dashboard passphrase are separate ACL-protected private files. They are never echoed or sent in arguments. The dashboard uses username `owner` and the generated password in the private dashboard-password.secret file (open privately on the same host; do not share). Basic authentication is loopback-only by default. The installer does not create inbound firewall permissions, and the existing router/ISP is not contacted during setup.

To run after review, use the generated `Start-CacheAgent.ps1` from the same user's private data directory. For unattended operation, an authorized local administrator may review a Windows Task Scheduler task that launches this script as **that same user**, with no elevated privileges. This package does not register any task or Windows service automatically. Review runtime, ACL, service account, logs and recovery on a real Windows test system before enabling unattended startup. Stop the agent by exiting the process; no traffic services are affected.

### LAN access (optional and disabled)

Default access is loopback HTTP. Only explicitly configured LAN access permits a private IPv4 bind plus a matching private subnet CIDR, TLS certificate and private key paths and owner authentication. No wildcard bind, public IP, public subnet or plaintext LAN HTTP is admitted. Any inbound Windows firewall rule requires separate approval; restrict it to the chosen port and matching private subnet only. The installer intentionally does not open one. No internet-facing dashboard is supported.

### Measured telemetry and sync

A future verified cache engine/exporter writes its atomically updated `measured-metrics.json` in the private data directory. Its contract is cumulative daily counters: ISO `record_date` (YYYY-MM-DD), nonnegative safe-integer `total_hit_bytes`, `total_miss_bytes`, `total_requests`, and nonnegative measured `peak_speed_mbps`; optional real service status or service counters. No exporter is bundled. Do not supply invented measurements: absent/invalid measurements block sync. The agent observes actual filesystem disk totals and a configured/detected private interface; multiple interfaces use the current default-route interface or an optional configured interface name (never a static IP). Storage path sharing is OFF.

At boot and every 60 seconds (optional 10-second active interval with non-overlapping requests), the agent detects the current private LAN IPv4 and attempts measured sync. A missing, invalid, stale or decreasing measured export sends a device-only heartbeat with real IP/disk/OS observations and no cache counter fields. The dashboard's owner-authenticated, same-origin CSRF-protected Sync button also sends an HTTPS POST to the ERP `/api/cache/sync` with the registered Bearer token and measured data. A new acknowledged heartbeat gets a new random request ID even when measured counters do not change. A pending ID/body and separate SHA-256 integrity digest persist across retries. Decreasing same-date cumulative counters are withheld; device-only heartbeat preserves policy/online state without inventing traffic counters. Stale, invalid, malformed or unreachable license information never turns on acceleration. ERP policy is metadata only: pause, prefill and cleanup are not live traffic actions.

### FIFO preview

The optional future engine owns `owned-manifest.json`, version 1 with `files:[{path, bytes, sha256, created_at}]`. For an active valid policy, the manual dashboard preview checks dedicated-root containment, file metadata, exclusive file ownership (no hardlinks/symlinks/aliases) and SHA-256 against the manifest, orders oldest first and calculates candidate bytes. The agent never deletes files, even when local opt-in is set. Real deletion remains intentionally withheld until a trusted engine-owned manifest and Windows-native race-safe reparse/handle verification are implemented and tested. No arbitrary path cleanup, ERP record deletion, or automatic retention mutation is performed.

## Isolated fixture tests

```powershell
node --test agent.test.mjs
```

The tests exercise actual loopback mock HTTP sync, stable retry receipts, data validation, BYPASS behavior, synthetic isolated temporary files, and authenticated/CSRF-protected local HTTP dashboard. No real ERP, Windows firewall, Node installation, live cache, service or destructive filesystem actions are used. PowerShell installer and Windows ACL/reparse handling still require a real Windows isolated acceptance run.


### Optional existing Lancache/Nginx log discovery (read-only)
The owner may configure log_metrics with enabled=true, format=NGINX_CACHE_JSONL_V1, complete_daily_log=true, approved_root=<absolute existing log folder>, relative_path=<daily log filename>. Only verified custom Nginx/Lancache JSONL with timestamp (ISO timestamp), cache_status (HIT or MISS), body_bytes_sent (integer) and request_time (positive seconds) is accepted. Owner attests that the selected file covers one complete day from midnight, including rotation. The bounded reader refuses unsupported, mixed-day, linked, incomplete or changing data. It sums observed HIT/MISS response bytes and counts; peak Mbps is maximum observed per-request throughput, not a whole-link peak. URL/client identifiers and extra fields are never uploaded. No existing Lancache/Nginx configuration is modified or read automatically.
