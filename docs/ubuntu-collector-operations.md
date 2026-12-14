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

Apply the release to an isolated ERP first. Configure the existing staff D1 session and passkey support for its HTTPS origin. Sign in with a platform Super Admin account and enroll a passkey in My Profile. Open **Network → Ubuntu Collector**, select an active POP, enter a unique node name and choose **Create enrollment token**. Confirm the passkey. The page displays a checksum-pinned command for this installation and a separate single-use token valid for ten minutes. Run the command once in the Ubuntu provider console. Enter the token at the hidden prompt. The installation can also run from a verified local checkout:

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

## Runner activity and optional fixed-IP payment relay

The node heartbeat includes separate systemd service observations and GitHub Actions observations. The collector worker, CHR, notification bridge, GitHub runner and payment relay retain separate identities. The GitHub integration supports standard `actions.runner.*.service` units and the existing custom `jupiterbd-oracle-runner.service` unit. The actual registered runner ID, name and installed unit must be verified; a service name alone does not establish its role.

Merge an optional `runner` object into the root-owned `/etc/jupiter-collector-node/policy.json`, retaining its existing network and slot settings. Replace every example identifier with the verified values for this host:

```json
{
  "runner": {
    "repository": "OWNER/REPOSITORY",
    "name": "HOST-RUNNER",
    "id": 123,
    "unit": "actions.runner.OWNER-REPOSITORY.HOST-RUNNER.service",
    "control_enabled": false
  }
}
```

For the existing custom installation, use its verified custom unit in the same policy field. The node checks bounded systemd `User`, `WorkingDirectory` and `ExecStart` properties. The unit must run an unprivileged account and execute `run.sh` or `runsvc.sh` from that directory. Its public `.runner` registration metadata must match the configured runner ID, name and repository. The directory, script and metadata must have safe ownership and no group/world write permission; the public registration metadata must be readable by the node account. Missing, unreadable or mismatched evidence reports unknown and disables the target. The node does not read `.credentials`, runner environment files or logs. Provision access to public registration metadata through the trusted host setup; do not grant access to the runner's secrets.

Observation uses GET requests to `api.github.com` for that repository and runner only. Provision a dedicated, repository-scoped read credential as root in `/etc/jupiter-collector-node/runner-observer.json` with mode 0600 and the shape `{"token":"PRIVATE_READ_TOKEN"}`. GitHub documents **Administration: read** for [repository runner identity](https://docs.github.com/en/rest/actions/self-hosted-runners#get-a-self-hosted-runner-for-a-repository) and **Actions: read** for [workflow job metadata](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run). Give this credential no write permissions. The existing node installer conditionally adds a systemd `LoadCredential` entry when this private file already exists. Run the verified node installer with the existing enrollment to apply that unit and its exact local service allowlist. Credentials never enter the ordinary policy, ERP settings, heartbeat or workflow metadata.

Some systemd versions deliver the runtime copy as root-owned mode 0440 with an ACL granting read access to the service UID. The observer accepts that form only at `/run/credentials/jupiter-collector-node.service/runner-observer.json`, with the matching `CREDENTIALS_DIRECTORY` and exactly that read-only named-user ACL. The owning group and other users must have no access. Ordinary group-readable files, extra ACL entries, symlinks and unbounded credentials are rejected. This runtime compatibility does not change the root-owned source file's 0600 requirement or the existing enrollment identity.

The observer runs in a separate thread on a 60-second cycle, with bounded retries after API failures. The ordinary management loop keeps its existing cadence. A successful observation reports online/offline, the API's actual busy flag, the observation timestamp, and up to three jobs belonging to the exact runner, with four steps per job. In-progress runs are queried separately from recent history. Running or failed steps take priority when the display must truncate. Job/run IDs, commit SHA, workflow and job names, statuses, conclusions and timestamps are bounded structured metadata. Token-like values, authorization headers and URLs are redacted before transmission. Raw job logs and shell output are not downloaded. The existing immutable Oracle QA/publish receipts continue to show local build/test/deployment stages separately.

An absent credential, permission failure, runner identity mismatch or stale observation reports unknown; it never means idle or successful. Observations older than two minutes cannot authorize a runner action. The capped history is explicitly marked when truncated and is not a complete archive. Empty job history does not prove that no work is running; the independently verified runner busy flag controls availability.

Runner service controls default to disabled. The host administrator can set `control_enabled: true` and rerun the verified node installer to grant only the exact installed runner unit. ERP service actions use the existing Super Admin/passkey approval and immutable request/claim/acknowledgment flow. The node rechecks runner identity and busy status directly with GitHub immediately before executing a control. Busy, unreadable or identity-mismatched state denies the action; stop/restart also require the runner to be online. The node exposes no force, job cancellation, shell or arbitrary unit operation. GitHub can dispatch a job after the busy check and before systemd executes; this check is not an atomic GitHub drain. Schedule runner maintenance during a controlled dispatch window.

The payment relay is optional and applies only to provider operations whose merchant agreement actually requires an approved fixed egress IP. Incoming Pay Bill notifications and webhooks keep their existing ERP handling. The canonical relay unit is `jupiter-payment-relay.service`; neither the node observer nor the ERP service control installs it, configures provider credentials or turns it on implicitly. Provision it separately using the reviewed [payment relay instructions](../tools/payment-relay/README.md) after confirming the provider's API specification and IP requirement.

The node's separate public control policy can then include this optional object. The example domain is a placeholder; use exact provider-approved HTTPS endpoints without embedded credentials, query strings or fragments:

```json
{
  "payment_relay": {
    "fixed_ip_required": true,
    "control_enabled": false,
    "approved_endpoints": ["https://merchant.example/exact-operation"]
  }
}
```

Relay Start/Stop/Restart is advertised only when the exact unit is installed and this policy explicitly enables controls with a nonempty approved endpoint list. Reapplying the verified node installer updates the scoped polkit allowlist. The relay runtime independently enforces its own private merchant policy; the node never reads that secret file. A running unit reports service state only. The ERP continues to show merchant verification required until provider connectivity, fixed egress approval, merchant authentication and payment receipt behavior have been validated through the provider's approved test procedure. A local service status or synthetic test cannot establish merchant readiness.

## Production release checks

1. Verify `main`, the candidate SHA, frozen script hashes, local build, typecheck and regression results. Run the six Oracle/CHR tests on the same candidate. Use a disposable VM and isolated node to exercise systemd/polkit controls, Docker, the vault timer/restore and the paired test gateway.
2. Take a fresh full production D1 export, verify SHA-256 and an isolated restore, rehearse the migrations twice on a second copy, record the verified backup and take a D1 Time Travel bookmark immediately before DDL. Compare existing object definitions before applying. The prerequisites are `2026-11-29-staff-session-d1-authority.sql`, `2026-11-29-staff-passkey-recovery.sql`, followed by `2026-12-09-collector-host-control.sql`. The original passkey migration includes a one-time column addition. Use the release planner on a verified copy to handle existing columns and check the postflight.
3. Provision `STAFF_SESSION_D1_MODE=authoritative` and `STAFF_WEBAUTHN_ORIGIN` equal to the exact HTTPS ERP origin in the final deployment. Validate administrator sign-in, passkey enrollment and recovery on staging before changing live session authority. Deploy the tested artifact once, then verify the release header, the anonymous node route, authenticated status, host heartbeat and receipts.
4. After release the owner can set both email secrets together from a private PowerShell window using `scripts/set-recovery-email-secrets.ps1`. The Resend provider must verify the sender domain. Email changes in My Profile require the current password and a verification code sent to the new address.


### Storage provider planning (draft, no active transport changes)

The existing Storage & Retention page accepts separate desired rules for ping, graph, monitoring, BTRC, media and backup. Existing v1 drafts are read without changing any active configuration. New provider profiles are tenant-scoped nonsecret account/resource identifiers with a credential reference, never raw access keys. The default active Collector, BTRC, media and backup adapters are unchanged; a desired ON/OFF flag or a saved selection is not a runtime switch. Do not connect a provider by changing existing router credentials or frozen scripts.

External profile kinds cover Oracle/Ubuntu, external logs, Prometheus/Grafana, Firebase Realtime DB, Upstash Redis, Backblaze B2, Cloudinary, Cloudflare R2/D1 backup, GitHub private vault and Telegram backup. Only Cloudflare metadata read probes are implemented for external profiles at this stage. For an independently provisioned, read-only Cloudflare token, a trusted deployment operator can admit the exact tenant, credential reference, provider kind, account ID and bucket/database ID using a Worker secret named `STORAGE_PROVIDER_CONNECTIONS_JSON` (array of objects with keys `tenant`, `credentialRef`, `kind`, `accountRef`, `resourceRef`, `readToken`). Never commit the actual secret or provide it in a chat. The server sends only a GET to the official Cloudflare resource metadata API for an exact admitted profile and never returns its token. Account references and resource identifiers are entered dynamically. A positive receipt means read access only, not permission to write, a working backup, or completed media transfer. Do not activate automatic backup until an independent restore is certified.

All selected providers require further capability admission, actual isolated write/read verification, capacity and retention checks, tenant isolation, idempotent delivery and rollback before any routing switch. Preserve BTRC mandatory retention and finance/customer records, and do not send private customer records or backup plaintext to GitHub or Telegram. No deployment or live configuration change follows from these draft files.
