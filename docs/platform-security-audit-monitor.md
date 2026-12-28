# Platform Security Audit Monitor (branch only)

Owner-only Master Settings. Configure the provider target and least-privilege
read-only token through the UI (no token reveal). A separate runtime Worker
secret, `SECURITY_AUDIT_ROOT_KEY`, must be provisioned by the owner in a
future separately approved deployment. The new additive D1 migration must be
reviewed, backed up and installed separately before enabling the monitor.
No provider is activated by migration or code deployment.

GitHub requires access to repository traffic (Administration: read), repo
metadata/activity, collaborators, hooks and Actions as appropriate. Clone and
view totals are the provider's rolling 14-day aggregates, not individual
cloner identities. The current fork/collaborator snapshots provide the first
30 provider identities in the encrypted owner-only details. Approve a
baseline only after independently reviewing the full provider roster.
Cloudflare v2 Audit Logs Read permission provides a bounded 24h audit view
where available. Legacy fallback on unsupported v2 returns a bounded page
explicitly labeled legacy; a denial or rate limit never triggers fallback.
Login/actor/IP/resource coverage depends on the provider API and plan.

Read-only HTTPS requests use fixed official API origins (never user-controlled
URLs), reject redirects, bound responses at 512 KiB, time out at 8 seconds, cap
pagination at three pages and use explicit unavailable/limited/denied states
instead of fake zero counts. Existing five-minute Worker schedule checks
enabled providers at an owner-configurable 15–360 minute interval (default 60), with bounded exponential failure backoff up to 24 hours. Manual check requests are queued for the next existing wake (15-minute minimum interval; no bypass of active failure backoff), not instant external calls. Clone traffic is provider-delayed; no instant clone detection is claimed. Webhook delivery metadata is fetched only from the official GitHub API and scoped to the first three listed hooks and ten recent deliveries per hook; denied, limited and unavailable capabilities are explicit. No delivery headers, bodies, callback URLs or secrets are retained.
The owner may configure a daily clone threshold (0 disables that alert).
A changed approved fork/collaborator baseline or exceeded threshold produces
a redacted in-app audit event and owner alert, deduplicated and cooled down.
There is no new scheduled trigger, webhook registration, SMS or paid service.

Optional GitHub signed fork/member receiver: `/api/security-audit-monitor/github-webhook` is disabled by default and requires the provider enabled, owner-provided 32+ character signing secret, an independently verified repository numeric ID and full name, and a fresh encrypted repository snapshot. Native Web Crypto HMAC-SHA256 verification authenticates the raw bounded body (including the optional signed setup ping); no actor, IP, payload, header or signing secret is stored by the receiver. The receiver persists only keyed subject/body fingerprints and timestamps, scopes replay detection independently of delivery headers, and cooldowns repeated same-subject alerts. Matching baseline differences already alerted by signed delivery are not alerted a second time during polling. GitHub does not sign a delivery timestamp, so fingerprints are deliberately not expired; receipt count is capped at 2,048 per isolated installation and further new receipts fail closed. The owner configuration panel displays the receipt count/cap and stopped status without displaying any fingerprint. Any lifecycle cleanup/secret rotation requires separate owner approval. Existing webhook setup must be configured manually after deployment and repository verification; no registration, secret generation, or external alert delivery occurs now. Signed events are persisted immediately; the owner Alerts panel refreshes its local data every 30 seconds while visible, without contacting providers.

Only current encrypted metadata snapshots are retained (replaced on the
next successful check; failure clears stale snapshots; OFF clears snapshots).
UI suppresses snapshots older than 24 hours. Baselines retain only keyed
fingerprints, not actor identities. Raw provider responses, tokens, credential
values, identities, IP addresses, and URLs do not enter audit logs. The
owner-visible identity/IP data is bounded and scoped to encrypted snapshots.
No tenant controls, billing, frozen RouterOS or collector code are changed.

Tests use isolated SQLite and generated synthetic credentials with mocked
provider requests; they do not certify real provider permissions or availability.

References: https://docs.github.com/en/rest/repos/webhooks and https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
