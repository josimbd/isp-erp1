# Ubuntu Cache Agent — review-only package

Independent zero-dependency local control and telemetry package. It uses the byte-identical agent core and Light/Dark dashboard as the Windows package, with an Ubuntu installer. It detects Ubuntu from the OS release file and the current LAN IPv4 at every sync. It operates through NAT/CGNAT using outbound HTTPS only. There is no inbound forwarding, public IP requirement, resolver/proxy, HTTPS interception, traffic engine, firewall modification or fabricated cache hit.

## Safe installation

Prerequisites: already installed Node.js >=22 (review/install from the official Node.js distribution separately if absent), Bash, findmnt, df, and a non-root user who will own and run the agent. No packages or runtime are installed automatically. Choose a new dedicated folder beneath an existing non-root mounted filesystem, reviewed by the owner. The installer checks findmnt and displays df, and refuses existing data/cache paths or linked ancestors.

Run install.sh with --erp-origin <ERP HTTPS origin>, --mount-target <existing mounted path> and --cache-root <new folder under mount>. This is a read-only plan. After review, repeat with --confirm-create to create only the new private directories. Optional --dashboard-port overrides the automatically selected loopback port.

The only secret prompt is the registered ERP node token. The installer writes secrets into the intended non-root user's private data directory (0700, files 0600), generates a separate random dashboard password and never prints it. Open its private dashboard-password.secret file locally to sign in with username owner. Do not paste either credential in messages, command-line flags or logs.

No actual service or systemd modification is made by default. A proposed unit is written to the private directory. Add --install-user-unit only together with explicit --confirm-create to copy the unit into the user's private systemd configuration. It is not enabled/started automatically. Following installation and access review, use printed manual startup or separately review systemctl --user daemon-reload and systemctl --user start jupiter-cache-agent.service. Agent refuses root execution and rechecks current ownership, file modes and selected mount at startup.

Dashboard is loopback HTTP by default, with username/password, CSRF and Light/Dark mode. Explicit LAN opt-in requires TLS and private IPv4/subnet restriction. No public bind or inbound firewall changes are supported.

## Real telemetry and storage limits

The agent attempts measured heartbeat at boot and every 60 seconds. Set heartbeat_interval_ms to 10000 only after reviewing load; overlapping requests are suppressed. It detects the current LAN IPv4 from live interfaces/default route rather than saving a static IP; an optional report_interface name disambiguates. No public IP is sent or required.

A genuine engine/exporter supplies measured-metrics.json with ISO record_date, actual cumulative daily total_hit_bytes, total_miss_bytes, total_requests and measured peak_speed_mbps. Absent, malformed, stale or decreasing measurements trigger device-only heartbeat (real IP/disk/OS metadata); all HIT/MISS/request/peak counter fields are omitted. An authenticated manual Sync action performs the same protocol. Each new heartbeat after ACK receives a fresh random request ID even when counters do not change. Pending request ID/body and an integrity digest remain stable for retries; changed LAN address creates a new cumulative snapshot so stale IP is not re-sent. Network calls use HTTPS to /api/cache/sync, configured Bearer token, timeouts and no redirect following.

Optional owner-selected existing Lancache/Nginx log reader:
log_metrics configuration requires enabled=true, format=NGINX_CACHE_JSONL_V1, complete_daily_log=true, approved_root=<existing log folder>, relative_path=<daily log filename>.
It requires a verified custom JSONL single-day log, complete since midnight, with timestamp (ISO), cache_status (HIT or MISS), body_bytes_sent (integer) and positive request_time (seconds). Unknown/mixed-day/linked/oversized/changing/incomplete data are held. Only aggregates are synced; peak Mbps is maximum observed per-request throughput, not whole-link peak. No URLs/client IDs or extra fields are uploaded. No web server/log config is automatically changed.

Owner-selected manifest-registered FIFO preview verifies only dedicated-root candidate entries, their file identity and SHA-256. It is dry-run even with opt-in; no files are deleted. Actual engine integration, OS-native race-safe deletion, trusted ownership verification and physical production acceptance remain separate. License invalid/stale, ERP unavailable or paused always leaves traffic BYPASS; valid license cannot activate traffic without a tested engine.

## Fixture checks

Run node --test agent.test.mjs, bash -n install.sh, and bash install.sh --help.
Tests use synthetic temporary directories and local mock HTTP. No actual Ubuntu installation, privilege change, firewall operation, service activation, ERP contact or production deletion is performed.
