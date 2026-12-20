# Direct Oracle ERP release

The Oracle timer checks the repository origin configured in `/opt/jupiterbd/isp-erp` every minute. The owner checkout and running Collector are independent of the disposable QA checkout. The timer and the Super Admin **Deploy Now** button take the same host lock. The QA account fetches the exact main commit, installs the locked dependencies, runs typecheck, the regression entrypoints and a production web build. Checks that require the compiled Worker or browser assets run after the build. The publisher rechecks main and performs one live Wrangler deployment using the built configuration and existing production variables. The release receipt is the matching SHA from the ERP domain.

## Temporary test-phase Build-Only mode (owner approved 2026-12-20)

The exact pinned release-mode file is installed root-owned. BUILD_ONLY runs the normal exact SHA build and compact freeze/schema checks, but skips long pre/post regression suites with an explicit log message. The existing QA receipt means successful qualification under the installed policy, not that full regressions passed. GitHub requires the original PR Build and an actual exact Main build. All migration, preflight, secrets, publisher lock and release receipt checks are unchanged. FULL_QA restores the original regression runner; restore the four automatic GitHub job conditions at the same time through an owner-approved policy release. Manual dispatch of Fast ERP checks still runs the full suites.

## First installation

Pass the public Cloudflare account ID as `install.sh COMMIT --account-id ACCOUNT_ID` to skip entering it at the terminal. The installer displays the chosen account and prompts privately for any missing tokens.

Install the reviewed release on the host using the existing privileged installer. For a private repository, the timer needs a GitHub contents-read credential. If the installer must advance main after QA, the owner checkout also needs push access. Installing a commit already on main only requires read access to GitHub. The publisher needs Worker deployment, Worker settings read and D1 read access. The separate schema service needs permission to export, read and edit the production D1 database. The installer accepts a separate root-owned mode-0600 credential at `/etc/jupiter-oracle-deploy/d1-migration-token` or uses the existing deployment credential with its granted scopes. The QA account receives only the GitHub read credential.

The host needs the project's Node 22 runtime (22.23 or compatible), npm, Python 3.11+, systemd/polkit, Git, curl, flock and the system libraries for Chromium. The Ubuntu installer provisions python3-venv if needed. The QA service installs the pinned schema-test wheels into its own virtual environment and runs the white-label schema check first in the regression phase. The remaining Linux checks use python3-pexpect, qemu-system-x86_64, qemu-img, netcat, OpenSSL and the installation's checksum-verified, read-only x86 RouterOS 7.24.5 test image and manifest at `/usr/local/share/mikrotik-chr/chr-arm64-clean.qcow2` and its adjacent `.json`. The live CHR disk is never a fixture. The QA user needs read and traversal access to the clean image and to the owner checkout's Git configuration. Source files, caches and the browser install consume local disk.

Enter the printed **public pairing ID** in **Network → Ubuntu Collector**, select the correct POP and confirm with the Super Admin passkey. The node keeps its bearer locally. Already-enrolled hosts retain their identity. Other VPS nodes use the existing expiring enrollment-token flow. Logged stage and test names go into the immutable ERP host audit with a per-event identity. If the ERP is temporarily unreachable, the node replays its local release records. Each producer retains the latest 4,096 records. Full process output is available in the VPS journal; the ERP displays release stages and failed test names.

## Production prerequisites and recovery

After exact-commit Oracle QA, the timer checks the live binding, release ancestry and historical migration files. Its `jupiter-oracle-schema.service` verifies that the qualified commit contains exactly the installed, reviewed migration files. The fixed release order is:

1. `2026-11-29-staff-session-d1-authority.sql`
2. `2026-11-29-staff-passkey-recovery.sql`
3. `2026-12-09-collector-host-control.sql`
4. `2026-12-02-collector-automation.sql`
5. `2026-12-02-mikrotik-agent-operations.sql`
6. `2026-12-03-vpn-node-registry.sql`
7. `2026-12-03-vpn-node-authorities.sql`
8. `2026-12-10-router-verification-clock.sql`
9. `2026-12-06-unified-configuration.sql`
10. `2026-12-12-commercial-licenses.sql`
11. `0102_zero_code_master_studio.sql`
12. `2026-12-13-zero-code-page-inspector.sql`

The Studio migrations use full filenames in the D1 ledger. The existing BTRC migration also begins with 0102 and has a separate ledger entry. The master migration installs the configuration tables and default catalog. The Inspector then installs column visibility and page definitions. Tenant settings, client metadata and transaction records are preserved. Use the pinned Oracle installer for this release so its schema service can verify both SQL digests and rehearse them against the verified backup before applying them.

The commercial license migration adds an empty `commercial_licenses` table to the master database. The launch checks require `MASTER_INSTALLATION` and `LICENSE_SIGNING_SECRET` as Cloudflare Worker secrets on the master. Installation staff must provision the master flag as `true` through the protected deployment process. The preflight checks secret names and types without reading their values, rejects plain variable overrides, and probes the registry columns after migration. Keep both secrets off customer installations.

The router clock migration preserves the last configuration timestamp independently of Agent heartbeats. The schema service rehearses and backs up this addition along with the other reviewed migrations.

The additions are pinned in the trusted installer, preflight and schema planner. They add the automatic-backup/host-alert storage, typed MikroTik operation/session metadata, and tenant-scoped VPN node registry, resource claims, one-use grants, encrypted certificate authorities and diagnostic receipts. They do not enable schedules, alerts, router operations or VPN services. The installer checks the committed bytes before replacing installed release tools. The schema service also compares every reviewed SQL file in the qualified commit against the root-installed bundle. Unreviewed pending SQL, changed historical migrations, incompatible parent tables, conflicting object definitions and duplicate unresolved host alerts hold the release. The post-migration readback checks the new VPN columns as well as the existing collector/session schema. See the login and recovery acceptance steps in [Ubuntu Collector operations](../../docs/ubuntu-collector-operations.md).

| Added migration | Reviewed SHA-256 |
| --- | --- |
| `2026-12-02-collector-automation.sql` | `f03b7d3ed99e8f86b9e56be8c62513e7a723a928d2e253626b0e292a0caaefea` |
| `2026-12-02-mikrotik-agent-operations.sql` | `692ca298c050a524828bed775535e6fc5ce91c859fb39a67fee731aaab7943bd` |
| `2026-12-06-unified-configuration.sql` | `73183a55097fe53a1e9d6e5d8565700fae0f1004d208950d7e737b5e7215fe0a` |
| `2026-12-10-router-verification-clock.sql` | `4d9961ddc31c370938d5794ac635b8a16be60272352bd0896fdb4358b96ab025` |
| `2026-12-12-commercial-licenses.sql` | `619358acdd4cd8c4ca77fd7420d7b3d5ea480ef4a2bf2f54f91b5f44effa9017` |

When changes are required, the service exports D1, encrypts and decrypts the export, verifies its digest, restores it into an isolated SQLite database and rehearses the plan twice on a second copy. It saves the encrypted snapshot and restore receipt under `/var/lib/jupiter-oracle-schema/`. Preserve the root-only `/etc/jupiter-oracle-deploy/schema-backup-key` in the installation's recovery storage. The service records a fresh Time Travel bookmark and submission intent before sending the reviewed schema changes and ledger inserts together as one D1 batch. It verifies the ledger and object definitions after the write. An already-migrated database skips the export and write.

The publisher rechecks the live revision and GitHub main before the single Wrangler upload. A failed prerequisite is checked again after an hour. Following a definite D1 write authorization denial, the same credential has a 24-hour export backoff. QA failures wait for a new commit or a passkey-confirmed manual retry. A lost response is reconciled against the schema or live release header before any repeat submission. For an unresolved D1 submission, use the private receipt, the pre-DDL bookmark and the current migration ledger to establish the result before clearing the hold.

The host executes the root-installed supervisor under `/usr/local/lib/jupiter-oracle-deploy`. On hosts running an older supervisor, updating main delivers application source to QA. Activating a changed supervisor, polkit rule or systemd unit requires the trusted host installer. The publisher and QA accounts cannot replace those files.

## Storage provider credential key

The reviewed installer provisions a dedicated storage vault key after owner-design verification and under the existing release lock. It creates `/etc/jupiter-oracle-deploy/storage-vault-secrets.json` once as a root-owned mode-0600 file containing only `STORAGE_VAULT_ROOT_KEY`. Before first creation, read-only checks require the live binding to be absent and the bound D1 settings namespace to contain no encrypted provider credentials. Existing valid local bytes are preserved. A missing local file with an existing remote secret, existing encrypted credentials, malformed JSON, unsafe permissions or unavailable metadata stops provisioning for recovery; no automatic rotation occurs. The key is independent of payment and schema-backup keys.

Only the timer and manual publisher services receive this file through systemd `LoadCredential`. QA and the schema service do not receive it. The publisher validates the exact JSON and rejects configuration shadowing before migration, then rechecks the remote secret immediately before the existing single upload. Every upload decision also requires the encrypted credential namespace to be empty, including when a local key already exists. First enrollment passes the credential mount directly to Wrangler `--secrets-file`; it is never copied into the build or artifact directory. If the remote secret already exists, the publisher omits that option and inherits the remote value without claiming it matches the local recovery file. No separate secret deployment is performed.

Completion and ambiguous-upload reconciliation require both the existing exact live release header and the remote `secret_text` binding. Provider accounts remain optional during release; administrators can save profiles now and later test and save their credentials through the ERP. Preserve the root-only JSON in the installation's protected recovery storage. If both key copies are lost after credentials were saved, recover the original key rather than generating a replacement.

## Activate this reviewed bundle on Ubuntu

An existing authorized owner terminal on the Ubuntu host must run the trusted installer. Updating main or pressing **Deploy Now** does not replace the privileged migration bundle. There is no Collector action that runs an arbitrary installer as root. Use the release-specific command supplied with its exact commit and independent activation-helper/archive SHA-256 values. It uses the existing `/opt/jupiterbd/isp-erp` checkout and its owner credentials without checking out, resetting, stashing or discarding the owner's work.

The command checks the activation helper's bytes while copying them into fresh root-owned staging, then executes `activate-reviewed.py`. That wrapper verifies the bounded source archive, Git commit, allowed file paths and independent checksum before extracting into its own root-owned directory. It then invokes `install.sh` with the exact commit and supplied Cloudflare account ID. An optional public controller certificate artifact is installed first, only when it matches the existing protected identity and CSR. The wrapper starts the existing deployment service after the trusted installer succeeds; it does not implement another publisher or treat service completion as a release receipt.

For the current VPN-enabled release's archive contents and deployment-specific setup, see [Oracle VPN node release](../../docs/oracle-vpn-node-release.md). Generic ISP node enrollment remains in the [VPN node onboarding guide](../../docs/vpn-node-onboarding.md).

Review the exact commit before this privileged step. The installer preserves existing credentials, serializes against the release service, installs the fixed root-owned bundle and retains the existing service identities and permissions. When the candidate is ahead of main, it runs exact-commit isolated Oracle QA before attempting a normal fast-forward push through the checkout owner's configured Git origin. GitHub branch protection remains in force; a protected or diverged main must be resolved through the authorized review/merge process. When the candidate is already main, the timer still requires exact-commit QA and the schema gates before publication. The activation command does not establish a remote shell or use the PowerShell bootstrap.

Confirm activation and release from the local journal and receipts: `journalctl -u jupiter-oracle-qa.service -u jupiter-oracle-schema.service -u jupiter-oracle-deploy.service`, the installed `/usr/local/lib/jupiter-oracle-deploy/baseline`, and `/var/lib/jupiter-oracle-{qa,publish}/events.db`. A running timer or successful installer is not a publish receipt. Completion requires a matching `X-Jupiter-Release-Sha` response from `https://erp.jupiterbd.net/api/dashboard` and successful schema verification. The existing manual service, `jupiter-oracle-deploy-now.service`, can request another qualified main release but cannot activate this bundle.

The host installer installs the existing offline vault timer and notification bridge when their private configuration is already provisioned. Diagnostics use the node's approved network ranges, and TCP checks use only the selected registered device's management port. Container actions use pinned local images and internal bridges declared in the node's local policy. Vault credentials, decryption identity, approved diagnostic networks, container images, and a paired SMS/WhatsApp device are installation-specific. Follow the linked Collector guide for provisioning and acceptance.
