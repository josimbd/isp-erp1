# Ubuntu Collector operations

The Ubuntu Collector page is available at `/network/collector/ubuntu`. Each installation has a master collection switch and independent device switches. Missing policy on an active profile defaults to ON. Turning collection OFF preserves the device's saved discovery, ping, graph and monitoring choices, credentials and registration. Turning it back ON restores those choices. Archived devices and disabled registrations remain disabled. Last accepted ingest uses the receive time on committed telemetry records. The Oracle heartbeat, host counters, action receipts and router samples have separate timestamps.

The ISP selector is limited to the authenticated installation's actual authorized scope. On a standalone installation, **All authorized ISPs** contains that installation only; it does not query another ISP's database. Foreign ISP identifiers are rejected by the server. Creating a new ISP needs no fabricated collector registration: the collection defaults are ON, while enrollment, heartbeat and ingest remain pending until that installation's real host and devices are authorized.

Collection changes require the installation Super Admin, the current settings revision and a same-origin request. Changes are recorded in the existing immutable host audit. A stale page must refresh before saving. An invalid stored control policy fails closed. Separate agent registrations with the same software label remain separate controls and show their mapped router names; names alone never determine physical-device identity.

The pause also removes Oracle router candidates from the polling manifest and denies pending Oracle router/SNMP credential pulls before a client opens its device connection. Host heartbeat and approved bundle delivery continue. Existing terminal connection-test receipts remain readable. The frozen v7 PPPoE sync adapter stops persisting count observations while paused, including a pause racing the final database update. Typed command acknowledgments and an already owner-authorized manual backup still use their existing authorization and receipt paths; collection pause does not stand in for revoking those separate controls. Scheduled exports additionally recheck their current schedule, collection policy, requester's active role and scope, enabled workspace/backup features and export visibility before signaling or accepting an export. An upload that has already entered its authorized receiving state can finish its existing encrypted receipt. Frozen RouterOS template bytes are unchanged.

## ISP onboarding and read-only live tests

Open **Settings → Collector → Client ISP Onboarding** as the installation Super Admin. The collector card shows the reported bundle version, last heartbeat, number of assigned devices and number with recent poll attempts. Offline nodes have zero active polling. The VPS node list shows the last version reported by each management agent. Earlier agents that never reported a version show a dash.

For a new ISP, open **One-Click ISP Collector Setup / Tunnel Guide**. Enter the private management CIDR. Optionally select a POP, enter a node name and confirm the passkey to enroll VPS service controls. To connect via a MikroTik WireGuard interface, enter its public key, endpoint and port, the interface name and an available private collector tunnel address. Apply the generated peer through WinBox. The existing tunnel interface, site firewall and return route must permit the chosen management network. For an already routed LAN or VPN, leave the tunnel option off.

Paste the generated private cloud-init into the Ubuntu VM provider’s user-data field **before first boot**. Cloud-init installs the distribution SNMP client and, when selected, WireGuard tools and node controls. For an enrolled node it also provisions the validated management CIDR in a root-owned local policy; public SNMPv3 egress stays OFF until explicitly authorized on that host. The installer verifies the exact checksum. Setup tickets are installation-bound, expire, and can be redeemed once. The MikroTik peer only receives the collector public key. The Ubuntu configuration contains a private key when a tunnel is requested. Use the provider’s private user-data setting.

Open **OLT devices → Add SNMP OLT** or **Network Management → Add Device**. Enter the IP and community, choose an OLT type and set **Is Active** for read polling. An empty OLT name uses its saved host. Types without a firmware-specific optical profile use standard system and interface OIDs. The type and settings are saved per device.

Use **Advanced settings → SNMP connection path → Public DST NAT / SNMPv3 authPriv** for a forwarded public endpoint. Enter the read-only USM username, authentication and privacy protocols, both passwords and external UDP port. Allow the Oracle collector’s source address on the forwarding router. Its UDP rule must reach the device’s actual SNMP port. Oracle accepts a public grant only for the saved device address and port and verifies the pinned sysName and sysObjectID on each read. A host configured for private-only egress can reject public polling. The installed Net-SNMP client determines available algorithms. The node manager (`jupiter-collector-node`) controls the polling service (`jupiterbd-oracle-host`).

In **Switch/OLT → SNMP polling settings & live test**, the LAN/VPN path uses the saved read community for v2c. The initial UDP port is 161 and can be edited. Save the device, select its collector and confirm its expected identity. **Test Live SNMP** queues a read immediately. The result appears when the collector checks in, matched to that request. Oracle returns sysName and sysUpTime, or a specific failure. The operating system’s SNMP client determines supported v3 algorithms. A previously installed collector without this client reports that condition in the inspector. Router Oracle polling stays on v2c.

## Continuous SNMP reads on the installed host

Open **Settings → Collector → Live Inspector & Logs**, select the switch or OLT, and open **Oracle Ubuntu · continuous SNMP read**. An installation Super Admin with device edit access can reuse the saved v2c or v3 authPriv read credential for a switch or OLT. Enter the device's management IPv4 and UDP port reachable through the host's permitted private LAN or CHR/VPN, plus its independently verified sysName and sysObjectID. Choose **Start Oracle polling**. A device with a separately enrolled inspector collector keeps that assignment.

The installed Oracle service fetches the ERP bundle on its existing cycle. It checks device identity and reads uptime. The inspector shows the last verified reading and retries a failed read on a later cycle. **Stop Oracle polling** revokes the assignment. A changed inspector revision or replaced host registration requires review. Previously accepted data has its own timestamp. Host service and CHR operations remain under **Collector Nodes & Failover**.

## Primary and backup read polling

Enroll two nodes in the same installation and POP. Install the current node bundle on both, provision their permitted local networks, and keep the separately controlled collector service active. The node advertises `inspector-snmp-read` only when its embedded observer, local network policy and collector service are available. Unenrolled hosts are not assignment choices. Select the primary and backup, enable automatic polling failover, and set the offline threshold from 60 to 3,600 seconds; the default is 180 seconds.

The managed pair reuses the existing device-specific Oracle inspector grants. It reads the fixed sysName, sysObjectID and sysUpTime scalars with the saved **read** credential, verifies the pinned identity and records accepted results. It does not issue SNMP SET, receive write credentials, move PPPoE commands between hosts, or transfer vault ownership. Devices with a separate inspector collector retain that assignment. Legacy Oracle polling continues for other POPs and devices without a POP. Public DST NAT retains its saved public address/UDP port, SNMPv3 authPriv and identity checks; each participating host also needs explicit `allow_public_snmp_v3: true` in its local node policy.

An online, capable primary is preferred. If its heartbeat becomes stale or its polling service stops, a capable online backup in the same POP is selected. A recovered primary is selected again. Revoking the primary's enrollment disables the managed pair until its configuration is reviewed. The board reports the selected node separately from the configured preferences and capability readiness.

Every read uses an expiring lease tied to the device revision, Oracle registration generation, collection policy and authenticated node. Claim and acknowledgment both check the current assignment in their final database write. A previous primary's late acknowledgment is rejected after a handover, and a previous backup's acknowledgment is rejected after failback. An active lease with an unknown result is allowed to expire before another read is issued. A device or master pause prevents new managed reads and rejects a pending managed acknowledgment while paused. These checks also apply if the primary recovers between initial selection and the final database write.

Management commands keep the existing nominal 20-second polling cadence. Managed reads run in an independent background loop, with at most four fixed read tasks per pass and a 30-second interval between passes. Device timeouts therefore do not block management heartbeats or command polling. Host Start/Stop/Restart targets the collector worker; the management listener remains running. A host failure is detected after the configured freshness threshold, and an outstanding read lease may add a wait before handover. No zero-delay execution guarantee is made.

## Host enrollment

The existing Oracle read-only connection test still reports its own test-only status. Production ingest flows through the separately authorized telemetry registrations. A successful API connection, a healthy VPS or a default-enabled profile alone does not produce an ingest timestamp.

Apply the release to an isolated ERP first. Configure the existing staff D1 session and passkey support for its HTTPS origin. Sign in with a platform Super Admin account and enroll a passkey in My Profile. Open **Network → Ubuntu Collector**, select an active POP, enter a unique node name and choose **Create enrollment token**. Confirm the passkey. The page displays a checksum-pinned command for this installation and a separate single-use token valid for fifteen minutes. Run the command once in the Ubuntu provider console. Enter the token at the hidden prompt. The installation can also run from a verified local checkout:

```bash
sudo python3 -I scripts/mikrotik/collector-node.py --install "$ERP_ORIGIN" "$NODE_ID"
```

Ubuntu needs Python 3, systemd and polkit. The node generates its long-lived credential on the VPS. Only its hash is registered in D1. The node's independent systemd service uses outbound HTTPS and a systemd credential. Its narrow polkit grant controls the managed collector, CHR and locally installed operation units. Stopping or restarting CHR leaves the management service running. Revoking the node in ERP invalidates future polls and acknowledgments. A claimed action with no ACK expires with unknown execution outcome. Inspect the host state before issuing a replacement.

An HTTP 401 from `/api/collector/node` means the presented node identity and credential do not match an enabled enrollment in this installation. Check the page's enrollment readiness and complete the existing sign-in/passkey pairing flow. Do not insert a registration directly into D1, substitute another host's key or disable authentication. The node backs off authentication and overload errors from 30 seconds to a maximum of five minutes without changing its credential. An Oracle heartbeat or a successful installer download does not by itself enroll the independent node manager.

The host administrator can provision these optional policies at bootstrap. Directory ownership is root. `policy.json` and `containers.json` must be readable by the node user and writable only by root.

* `/etc/jupiter-collector-node/policy.json` takes `diagnostic_networks` (a list of authorized IPv4/IPv6 CIDRs), `slots` (any of `radius`, `syslog`, `messaging`) and optional `allow_public_snmp_v3` (default false). Diagnostics require an active device in the node's POP, a literal inventory address and a matching local network. Managed SNMP observation uses IPv4 targets; public targets require the separate v3 opt-in. A manually installed node starts with an empty network list. The new-VM setup guide provisions only the CIDR validated by the installation.
* `/etc/jupiter-collector-node/containers.json` maps each enabled slot to an `image` pinned with `@sha256:` and a `network` naming an existing, internal Docker bridge. Preload the compatible service image on the host. The image must run unprivileged with a read-only filesystem. Slots are ephemeral, limited to 128 MiB and half a CPU each, without host mounts or published ports. The node can create, start, stop or remove only the named slot. A service with a conflicting name or ownership fails closed. The existing CHR runs under its own unit.
* **Rotate logs** and **Clean cache** operate on the node's own bounded action history. The immutable ERP audit retains requested, claimed and final states. **Restart** is restricted to named services.

## Offline vault

Designate one owner-installation backup VPS for database-wide backups. R2 and the D1 snapshot remain distinct from POP access. Install `age`, `rclone` and Python 3.11+ on the designated host. Provision `/etc/jupiter-collector-vault` as root with mode 0700, and its three files as root with mode 0600. Keep an independent recovery copy of the age identity.

* `vault.json` needs `tenant` set to `owner_standalone`, the Cloudflare `account` ID, installation `database` UUID, `d1_token` limited to the applicable D1 export and read operations, `r2_root` in `remote:bucket` form for the Worker's BACKUPS bucket, `age_recipient`, a positive `max_sql_bytes`, and `daily_utc` in HH:MM form. Choose a low-traffic time. A full D1 export temporarily blocks database queries. Size the private runtime filesystem for the SQL file and restore drill, the host vault for 30 daily copies, and the R2 bucket within the installation's storage budget.
* `age.identity` holds the matching decryption identity. `rclone.conf` specifies the bucket-scoped R2 remote. Use the existing encrypted router-backup profiles and capture jobs to populate verified MikroTik/Huawei receipts. Each daily mirror includes the latest completed export for each device with a receipt. Devices without a completed export have no configuration in that snapshot.
* In the ERP deployment configure `COLLECTOR_VAULT_DATABASE_ID` to match the D1 binding on this installation. This enables passkey-protected download of a completed encrypted archive. A download ticket expires in one minute and belongs to its issuing session. The recipient needs the separately held age identity to decrypt it.

From the reviewed checkout on that VPS:

```bash
sudo bash scripts/mikrotik/install-collector-vault.sh
```

The timer takes one export per UTC day. It decrypts the encrypted SQL into isolated SQLite, checks its integrity, foreign keys, core counts and schema fingerprint, mirrors completed encrypted router config receipts, uploads to R2 and compares the remote bytes. Immutable retries reuse that day's local archive. The ERP enables downloading after the remote verification seal exists. **Vault restore drill** restores an isolated copy from the offline archive. Restoring over a live billing database remains a separate recovery operation. The installer grants neither D1 nor R2 credentials to the ordinary node service.

## Self-hosted notification bridge

The bridge accepts the existing Android SIM and WhatsApp relay request format. It encrypts notification bodies at rest and returns acceptance after the local SQLite commit. Delivery requires a paired Android SMS or WhatsApp service. ERP acceptance means queued. Device acknowledgment records downstream acceptance. A lost acknowledgment marks the message uncertain and prevents an automatic duplicate send.

Provision a root-owned private `/etc/jupiter-collector-bridge/bridge.json` with `tenant`, numeric loopback `port`, `storage_key`, `erp_token`, and `channels`. The keys under `channels` are `android_sim_gateway` and/or `whatsapp_qr_api`. Generate a distinct 32-byte cryptographically random lowercase hex key per purpose. Preserve the storage key across restarts. Use an installed Node version supporting `node:sqlite`. Install on a single host per gateway:

```bash
sudo install -D -m 0644 scripts/mikrotik/collector-notification-bridge.mjs /usr/local/lib/jupiter-collector-node/collector-notification-bridge.mjs
sudo install -m 0644 scripts/mikrotik/jupiter-collector-bridge.service /etc/systemd/system/jupiter-collector-bridge.service
sudo systemctl daemon-reload
sudo systemctl enable --now jupiter-collector-bridge.service
```

Expose the loopback service through the installation's authorized HTTPS reverse proxy. Use a tenant-specific origin and credentials. In the existing SMS Gateway settings choose **Android SIM Gateway** or **WhatsApp QR API**, save the ERP bearer under `apiKey` and the service's sender identifier under `senderId`. The independently approved HTTPS endpoint for that provider ends in `/queue`. The legacy invoice SMS gateway can use `/queue/android_sim_gateway`. The ERP SMS master switch applies. Configure WhatsApp linked-device pairing on the selected WhatsApp connector. A WhatsApp account or an Android SIM is required for real delivery.

The companion polls `POST /device/poll` with its channel bearer and JSON `{"provider":"android_sim_gateway"}` or the WhatsApp provider. On receipt of a job it delivers at most once and posts `id`, `lease`, `provider`, and `status` (`accepted`, `failed`, or `unknown`) to `/device/ack`. Each channel credential is isolated. No paid messaging API is called by the bridge. Carrier charges and host storage depend on the operator's arrangement.

## Production release checks

1. Verify `main`, the candidate SHA, frozen script hashes, local build, typecheck and regression results. Run the six Oracle/CHR tests on the same candidate. Use a disposable VM and isolated node to exercise systemd/polkit controls, Docker, the vault timer/restore and the paired test gateway.
2. Take a fresh full production D1 export, verify SHA-256 and an isolated restore, rehearse the migrations twice on a second copy, record the verified backup and take a D1 Time Travel bookmark immediately before DDL. Compare existing object definitions before applying. The prerequisites are `2026-11-29-staff-session-d1-authority.sql`, `2026-11-29-staff-passkey-recovery.sql`, followed by `2026-12-09-collector-host-control.sql`. The original passkey migration includes a one-time column addition. Use the release planner on a verified copy to handle existing columns and check the postflight.
3. Provision `STAFF_SESSION_D1_MODE=authoritative` and `STAFF_WEBAUTHN_ORIGIN` equal to the exact HTTPS ERP origin in the final deployment. Validate administrator sign-in, passkey enrollment and recovery on staging before changing live session authority. Deploy the tested artifact once, then verify the release header, the anonymous node route, authenticated status, host heartbeat and receipts.
4. After release the owner can set both email secrets together from a private PowerShell window using `scripts/set-recovery-email-secrets.ps1`. The Resend provider must verify the sender domain. Email changes in My Profile require the current password and a verification code sent to the new address.

## Collector-local telemetry staging

The Oracle receiver supports a separate telemetry SQLite database next to
`receiver.db`. Its authenticated `POST /telemetry` stores typed samples.
`GET /telemetry` serves bounded JSON and CSV exports with a separate read secret.
The two endpoints are for a dedicated installation receiver behind HTTPS.
Keep the receiver data directory writable only by its service account and root.

For staging, set `COLLECTOR_TELEMETRY_MODE=receiver-v1`,
`COLLECTOR_TELEMETRY_TENANT` to the verified installation ID, and
`COLLECTOR_TELEMETRY_ORIGIN` to the receiver's HTTPS origin. Set the
Worker's `COLLECTOR_TELEMETRY_WRITE_TOKEN` and
`COLLECTOR_TELEMETRY_READ_TOKEN` as secrets matching receiver
`COLLECTOR_TOKEN` and `COLLECTOR_QUERY_TOKEN`, respectively. Use two
different random secrets. The Collector workspace queries the receiver
through the installation's authenticated ERP session.

This staging mode redirects dedicated router ping, agent ping, interface
bandwidth, NMS ingest, Switch SNMP ingest and new monthly BTRC DIS reports
to the receiver. Monthly DIS views and CSV/JSON downloads read those reports
from the receiver while preserving access to pre-cutover reports. Raw sample
rotation excludes monthly DIS reports. Other monitoring pages still read
their existing sources. NMS features that depend on D1 sample processing,
including rollups, ONU auto-mapping and sample-derived alerts, still need
local-mode replacements.

The Collector workspace’s Retention view reads and saves the Linux receiver’s
raw sample age, storage limit and disk reserve. FIFO reclamation runs on
subsequent writes. Archive reports are not eligible for raw sample eviction.
New databases use SQLite incremental auto-vacuum. Existing databases reuse
freed pages but need an offline SQLite format migration before eviction can
reliably return allocated pages to the data volume under disk pressure.

The staged accounting endpoints retain validated raw PPPoE, flow, NAT and
DNS events in the receiver. New Monthly DIS reports read locally observed
PPPoE participation and join it to ERP subscriber metadata. The receiver
keeps session facts for 90 days independently of raw sample FIFO eviction.
The index covers accounting events accepted after this receiver update.
Pre-existing raw accounting events and D1 sessions are not backfilled
automatically. Existing saved DIS reports remain available. Staged daily PPPoE usage in the customer profile and bandwidth API uses
retained receiver counters, reported by Bangladesh calendar date. The
first retained counter establishes a baseline and is not counted as usage.
BTRC flow, DNS and NAT exports enrich unknown subscribers only when the
receiver can uniquely correlate their router, IP and observation time.
Agent-only IP snapshots provide point-in-time evidence. The Switch detail
page reads retained port snapshots by its authorized device and provides
CSV/JSON exports. Live customer charts and legacy session-history views
still read their prior sources.

On a receiver sharing a host with the WireGuard syslog spool, include
`compose.cef.yaml` alongside `compose.yaml`. Set
`COLLECTOR_CEF_HOST_DIR` if the local CEF path differs from
`/var/log/jupiterbd-btrc`. The overlay binds that directory read-only and the
receiver imports complete records from the most recent 31 daily files. The
Collector workspace BTRC query and CSV/JSON export include these records.
SQLite copies participate in the receiver's raw FIFO. The original CEF
spool keeps its own archive policy.

Staging read paths include packet-loss history, MikroTik interface bandwidth
graphs, NMS metric charts and the customer profile's PPPoE traffic and observed
session history. Scoped graph exports offer CSV and JSON. Bandwidth and NMS
aggregate on query from retained samples. Long ranges are limited to the
receiver's available retention window. The PPPoE traffic chart leaves reset
and long-gap rates unknown. Receiver session facts represent observed
activity and do not establish a current online or disconnected state.

Windows collector-local storage, automated ONU mapping, and the remaining
alert workflows still need migration before production cutover.


NMS staging writes preserve numeric hourly buckets for up to 90 days and
daily buckets for up to 365 days. These buckets are separate from the raw
FIFO, with sample counts, averages and extrema. The receiver derives
interface rates from consecutive increasing counters and skips gaps and
resets. Rollups cover observations accepted after this receiver update.
Existing raw events have no automatic backfill, and durable buckets use
the same SQLite storage budget as the receiver.


Staging NMS ingest transfers scoped rule IDs and thresholds from ERP to
the receiver. The receiver derives port down, high temperature and ONU
optical/status alert state transactionally with the sample. The NMS
dashboard reads those alerts for the operator's authorized devices and
enabled rules. In staging, the five-minute Worker job delivers active
receiver alerts using the current scoped ERP webhook configuration. The
receiver claims each alert occurrence before the POST and records the
result. Transport failures or interrupted claims require review because
the remote service may already have received the alert. A recovery and
new occurrence receive a new claim.


For staged group optical rules the ERP supplies configured splitter
membership, while the receiver evaluates fresh optical observations. It
evaluates only single-OLT groups with at least two members and complete
known signals. Staged ONU auto-matching on the NMS inventory uses recent
receiver ONU MAC and PPPoE caller observations, with ERP router links and
customer assignments checked before display. Explicit manual and
unlinked mappings take precedence. This projection covers ONUs already
registered in the ERP inventory and does not persist a match to D1.


### Windows receiver preview

In Collector onboarding select Windows and enable the local telemetry
receiver option. Install machine-wide Python 3.11 or later under Program
Files before running the checksum-verified installer. The installer prompts
for separate receiver-only read and write credentials. The Windows service
supervises the same receiver used on Linux, with SQLite and WAL files in
the service's restricted `Telemetry` directory. The receiver listens on
Windows loopback port 8080. Configure the installation's existing HTTPS
reverse proxy or tunnel to that endpoint and set the ERP receiver origin
and the matching read and write secrets for that installation. The existing
Collector Retention controls call the same receiver policy endpoints.

The Windows SCM lifecycle harness accepts `-TestLocalReceiver` to exercise
the packaged source, retention update and durable SQLite ingestion. Windows
service execution and reboot behavior require verification on Windows.
With receiver mode enabled, direct OLT snapshots, RouterOS status snapshots,
and PPPoE account card samples are sent to the receiver. ERP OLT monitoring,
router status, and router cards query the receiver for the scoped device.
The account card sample is separate from inventory, published session
pages, and the agent's independent heartbeat summary. Those stores have
their own migration requirements. Production cutover remains unqualified
until remaining telemetry producers and consumers are migrated and verified.


Receiver mode sends the agent's bounded PPPoE summary to the collector and
uses the durable receiver rollup instead of the scheduled D1 NMS rollup.
The summary is display-only and is checked against the currently enrolled
agent credential fingerprint before presentation.

For staged session-page validation, enable `COLLECTOR_SESSION_PAGE_MIRROR=1`
at a new generation boundary. The receiver durably stores the normalized
pages under the router and generation. Its authenticated read endpoint
exposes only complete published generations until expiry. Conflicting
replays and partial manifests are rejected. The Router Agent receives an
acknowledgment after both paths accept a page or publish the generation.
D1 still holds session pages for the command and snapshot fences during
this validation mode. Receiver mirroring does not implement standby
replication or promote a different receiver origin.

With the matching receiver deployed, `COLLECTOR_SESSION_PAGE_STORAGE=receiver`
can be tested alongside both receiver mode and session mirroring. Change
the setting between upload generations. The ERP retains generation and
progress metadata in D1 and submits the complete receiver-validated
projection to the existing customer state and session incarnation
transaction. New session pages are stored only on the receiver in this
mode. Existing D1 rows are preserved. Publishing also projects mapped
customer status and session incarnations into receiver SQLite. In this
mode the MikroTik Clients workspace and PPPoE Kick use that projection.
The receiver reserves a Kick once for the exact customer, generation,
session and incarnation. D1 still enforces installation authorization
and records command dispatch and receipts. Other ERP monitoring readers
still use the parallel D1 projection.

In mirror mode, PPPoE card counts match the D1 account inventory against the
exact published receiver generation. Deploy the receiver with the authenticated
`/session-membership` endpoint before deploying the Worker. An unavailable
generation makes card publication retryable. The query returns an aggregate
count and accepts at most 50,000 inventory names and 16 MiB of JSON.

The telemetry cutover scope is raw monitoring data, logs and session pages.
Client profiles, payments, billing, invoices, reseller and POP wallets,
inventory and control-plane records continue to use the existing D1 read,
write and retention paths. Receiver FIFO policies only apply to receiver data.

Collector config-sync reports the node's role and current selection for
same-POP read-only SNMP failover. The selection returns to an eligible
primary when its heartbeat recovers. The installation still has one pinned
telemetry receiver origin. Config-sync selection does not replicate
receiver history or switch router ingest or ERP history reads to another
database.


In session-page mirror mode the receiver also validates a complete manifest
before the ERP publishes it. An authenticated Kick needs a unique matching
username and session ID in that published receiver generation. The existing
D1 command claim still checks token, control revision and session incarnation
and now also fences against a generation change after the receiver lookup.

The receiver backup job includes the telemetry SQLite database if it exists.
This gives an integrity-checked point-in-time seed for a standby. It is not
continuous replication and is not used to promote the standby automatically.

A standby can serve history from a completed telemetry SQLite backup by
setting `COLLECTOR_HISTORY_SNAPSHOT` to its locally installed path. Publish
refreshes by replacing the file atomically on the same filesystem. The
standby opens each history query against an immutable copy. Use the standby's dedicated query token for
`COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN` and its HTTPS origin for
`COLLECTOR_TELEMETRY_STANDBY_ORIGIN`. History on the standby is current
through the most recently installed backup. Run `python3 backup.py --publish` on the primary alongside the receiver,
with the same `COLLECTOR_DB_PATH` and `COLLECTOR_HISTORY_EXPORT_FILE`.
The receiver serves the resulting backup at `/history-snapshot` when
`COLLECTOR_HISTORY_SNAPSHOT_TOKEN` is configured. Use a dedicated
replication token and an HTTPS route to the primary. Keep the token separate
from both receiver API credentials.

Run `python3 backup.py --follow` on the standby alongside its read-only
receiver, using the same `COLLECTOR_HISTORY_SNAPSHOT` path,
`COLLECTOR_HISTORY_SNAPSHOT_URL` set to the primary HTTPS snapshot endpoint,
and the matching replication token. Both loops default to 60 seconds.
An incomplete or invalid transfer preserves the previous backup. This
asynchronous snapshot replication can lag behind the primary and supports
history queries.

Deployment operators can provide approved pairs in the Worker secret
`COLLECTOR_TELEMETRY_RECEIVER_PAIRS`. Each entry has `id`, `primary`,
`standby`, `readToken`, `writeToken` and `standbyReadToken` fields.
Installation collector operators select a pair under Network → Collector
→ Settings. The browser receives the labels and HTTPS origins. Credentials
stay in Worker secrets. Choosing Deployment defaults restores the
environment-configured pair.


For Worker telemetry failover, configure the standby's separate ingest
credential as `standbyWriteToken` in the selected pair, or as
`COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN` for the deployment defaults.
Run the standby receiver with that credential as `COLLECTOR_TOKEN` and
set `COLLECTOR_STANDBY_INGEST_QUEUE` to a separate writable SQLite path.
Set `COLLECTOR_STANDBY_PRIMARY_ORIGIN` and
`COLLECTOR_STANDBY_PRIMARY_WRITE_TOKEN` to the primary receiver's
HTTPS origin and write credential. After committing an event to its queue,
the standby acknowledges the Worker. It removes the event only after the
primary acknowledges the same ID. History on the standby reflects the last
published backup. Queued records appear in history after primary replay and
the next backup refresh. This fallback covers Worker `/telemetry` calls.
For direct BTRC syslog, enable the CEF archive mount on the standby and
route syslog to that host during a primary outage. The standby reads its
own CEF spool, commits each complete record to the same SQLite replay
queue, then advances its local checkpoint. Source routing to the syslog
listener is managed by the network. Session-page transactions use a separate
path.

### Portable log agent: standalone mode (candidate, not a production installation)

The existing portable log agent has two mutually exclusive modes. The default
`LOG_MODE=erp` continues its authenticated outbound HTTPS heartbeat/configuration
protocol; there is no new inbound ERP administration port. Router-to-receiver
syslog still needs an authorized LAN, private VPN, or explicitly secured network
path. Standalone mode does not call ERP or upload existing raw history.

Download the code-only archive from the authenticated ERP Log Agent Downloads
page and compare its SHA-256 with the value displayed there **before** extraction
or elevating privileges. The private host configuration and entitlement are
separate and must not be placed in the archive. Do not copy a token into a shell
command or URL. Use the existing dedicated service account and provisioned
environment file. New installs default to `LOG_PRESERVE_UNVERIFIED=1`.
The macOS installer requires an explicitly provisioned non-root service account
and private environment-file path; Linux/Windows/macOS service installation and
reboot acceptance require dedicated test hosts.

Standalone requires `LOG_MODE=standalone`, `LOG_LICENSE_PUBLIC_KEY_FILE`,
`LOG_LICENSE_FILE`, `LOG_BIND_IP`, `LOG_SYSLOG_PORT`,
`LOG_MAX_STORAGE_GB`, and `LOG_ALLOWED_SOURCE_IPS`. The offline license envelope
contains base64url payload and Ed25519 signature. The separately provisioned
trusted public key is **not** a self-service issuer: only the established
commercial licensing authority may issue an entitlement. Actual entitlement
issuance/provisioning remains outside this candidate. The local agent only
verifies the signature, product identifier, expiry, and not-before claims.

For the local operator panel, explicitly set `LOG_PANEL_BIND`,
`LOG_PANEL_PORT`, and `LOG_PANEL_AUTH_FILE`. The latter is a private JSON file
with a random 16-byte hex salt and a 32-byte hex scrypt verifier of a strong
operator-provisioned password. Never store the password in that file. Non-loopback
panel access requires trusted TLS via `LOG_PANEL_TLS_CERT`,
`LOG_PANEL_TLS_KEY`. No automatic public exposure is supported. Local panel
sessions expire, require CSRF tokens for controls, and lock after repeated
failed login attempts. Only Start, Stop and Restart of the receiver are exposed;
not shell commands or arbitrary service control.

`LOG_DATA_DIR` retains the explicitly configured data location. When no location
is supplied, `LOG_AUTO_DISK=1` selects the largest eligible fixed writable local
volume when classification is available; unknown/removable/network volumes and
linked paths are not implicitly adopted. Pre-provision a writable approved
mount for the service account; an inaccessible disk will not be elevated or
formatted. The new preservation mode enforces no more than 90% capacity with
headroom and pauses with a critical alert rather than prune unverified evidence.
Legacy installations with explicitly preserved configuration retain their
previous policy; switching to the new guarded policy must be a reviewed adoption.
Archive-confirmed FIFO deletion is not implemented yet; until an independently
verified receipt protocol is available, no new mode automatically deletes
evidence. No existing log directory is moved.

The authenticated local dashboard adds, edits, disables and removes authorized router source profiles atomically with revision-fenced saves, and shows receiver state, disk
capacity and dropped record count. `LOG_EXPECTED_ROUTER_INTERVAL_SECONDS` is
optional and must reflect the router's expected syslog interval; absent data is
not proof of a disconnected router. Local raw search is a bounded literal match
and all results are labelled raw syslog, not verified subscriber attribution.
CSV is formula-safe; browser Print / Save PDF is a local convenience only.
Canonical NAT/PPPoE attribution remains on the existing audited ERP path.

Optional `LOG_ALERT_PROFILES_FILE` is privately provisioned JSON. Explicitly enabled generic HTTPS webhook profiles (id, kind=webhook, enabled=true, endpoint URL and optional authorization/x-api-key headers) are accepted. A named sms/email/telegram/discord/slack/whatsapp channel requires transport=json-relay and an opaque relay_profile identifier for an existing owner-managed relay that implements the documented JSON contract. No direct unverified vendor API is attempted. OFF profiles produce no request or failures. The adapter sends
event class and timestamp only, never router IP, raw records or credentials.
HTTP acceptance is not a delivered-notification receipt. Ambiguous outcomes are
not automatically retried. Direct provider sends, PWA push, remote forensic jobs, archive offload verification and live provider acceptance remain pending; do not enable unverified providers or advertise those
capabilities as working. No frozen RouterOS source is changed.

Optional outbound host control (ERP mode only): provision a distinct host
identity through existing passkey-approved Collector Hosts enrollment, and set
`LOG_HOST_MANAGEMENT_ENABLED=1` plus `LOG_HOST_CREDENTIALS_FILE`, a private JSON
file containing only the pre-enrolled node UUID and permanent token. It must
not reuse the log pairing token or the credentials of another running agent.
No new enrollment authority or arbitrary command route is introduced. The
adapter offers only typed collector receiver Start/Stop/Restart, keeps a
durable claim/receipt and stopped intent, rejects unsupported target actions,
and never returns raw log evidence in the immutable host action result. Lost
ACKs are retried exactly; an interrupted transition is not re-executed and
is reported as unknown. Firmware, router configuration, systemd, Docker and
other host actions remain on the existing separately authorized agents. The
optional host-management credential is not used at all in standalone mode.
Remote search needs an approved secure isolated result protocol; the existing
host audit result is deliberately not repurposed for sensitive log content.

#### Portable remote search, read-only telemetry, and archive admission

New ERP chunks written while remote search or verified offload is enabled
carry a private ownership marker bound to the ERP origin, collector ID,
size and content digest. A collector reassigned to another installation
must use a separate data directory. Older or unmarked evidence stays local.
The agent skips such files during remote searches and verified offload.
Keep the original directory and its markers together when backing it up.

Remote raw search is optional on an enrolled ERP portable agent
(`LOG_REMOTE_FORENSICS_ENABLED=1`); standalone archives are never silently
uploaded or searched. The existing authenticated BTRC page has a separate
remote raw search panel. Only an admin in the verified isolated owner
installation can enqueue a bounded 24-hour query for an online collector.
The existing log pairing token authenticates a distinct outbound poll and
lease; the result is encrypted in its own temporary additive queue table,
bound to the exact tenant, node credential digest, requesting staff, job and
purpose. A replacement token cannot claim or retrieve an old job. Jobs and
results expire after ten minutes. There is no raw evidence in host action ACKs
or audit payloads; canonical attribution remains separately labelled. Download
PDF or CSV only as the original requester. PDF escapes non-ASCII/control
characters as code points and rejects oversized exports rather than silently
truncating; CSV retains original field text with formula safety. A failed or
expired agent claim is not automatically re-executed. No production migration
has been applied by the development task.

Optional `LOG_READONLY_TELEMETRY_CONFIG` points to a privately provisioned
configuration JSON with explicit authorized_sources, private_networks,
the existing Oracle API probe's validated api configuration, and SNMP
task profiles for the existing fixed scalar inspector. Python 3 and its
existing platform transports must be available. The same approved helper
sources are included in the downloadable package; no RouterOS script or
protocol implementation is replaced. API/API-SSL measurement uses fixed
read-only commands, pinned identity, and trusted TLS when required; SNMP
uses only the existing private scoped GETs. Unsupported/failed probes are
reported unavailable, not invented as online. The local panel receives bounded
observations; it does not write raw telemetry or credentials to ERP. Existing
ERP network collectors remain authoritative for ERP dashboards. Never use
production polling as a development test; actual device/platform acceptance
still requires authorized hardware and a maintenance plan.

For ERP-connected safe-retention mode, `LOG_ARCHIVE_OFFLOAD_ENABLED=1`
permits marked new owned compressed chunks to enter the existing independently
provisioned Storage Manager encrypted non-expiring backup outbox. An enabled backup
rule and provider, fresh quota admission, exact source digest and every
fragment's verified readback are required. Queue insertion alone never permits
pruning. `LOG_ARCHIVE_PRUNE_ENABLED=1` additionally permits removal of the
oldest marked unchanged owned chunk only under actual disk/quota pressure,
after a fresh full fragment restore/readback and source digest verification against the currently enabled non-expiring destination. Existing
unmarked chunks, other paths, symlinks and protected BTRC source data are
never automatically adopted or deleted. Standalone without ERP cannot offload
via this bridge; it pauses under pressure. Storage providers must be
configured and admitted separately; real provider restore/recovery proof
and native installation tests remain release requirements.
