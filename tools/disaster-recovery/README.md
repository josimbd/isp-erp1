# Installation recovery agent

Run on an operator-managed Linux host with Node 22.16+ and Python 3.9+. Create two private, disjoint directories owned by a dedicated service account. Mount the archive directory on independent backup storage. Use one agent for each tenant and recovery directory. Keep the database source, agent configuration, encrypted archive root and isolated recovery root separate.

Set a random 32-byte hex archive key in the management host's secret store and retain a protected recovery copy. Set a separate high-entropy agent token on the host and in the installation Worker's `RECOVERY_AGENT_TOKEN` secret. The latter enables the permission-controlled Disaster recovery link in Backup & Recovery. The sample contains variable names only.

```json
{
  "tenant": "installation-id",
  "erp_origin": "https://erp.example.invalid",
  "archive_root": "/mnt/recovery-archives",
  "recovery_root": "/srv/recovery-slots",
  "export_config": "/srv/erp/exported-configuration.json",
  "key_env": "INSTALLATION_ARCHIVE_KEY",
  "token_env": "INSTALLATION_RECOVERY_TOKEN",
  "sqlite_source": "/srv/erp/business.sqlite"
}
```

For Cloudflare D1 remove `sqlite_source` and set `cloudflare` to an object with `account`, `database` and `token_env` identifying the authorized export. An optional exact `download_host` supports an installation-verified export hostname. The official D1 export can temporarily interrupt database queries; set an appropriate maintenance interval. The SQLite option uses its online backup API. Configure `export_config` to point to the intended installation configuration export. Document/R2 object recovery uses the repository's separate document backup path.

Run the host service under a supervisor, using its single-process lock:

```sh
flock --nonblock /srv/recovery-slots/installation.lock node tools/disaster-recovery/agent.mjs /etc/erp/recovery.json
```

In Backup & Recovery → Disaster recovery, enter a positive interval in hours or queue a manual backup. Every encrypted archive is authenticated, decrypted and checked using SQLite integrity/foreign-key checks and the ERP installation identity. An archive becomes selectable after verification. Restore writes a separate database and configuration slot. Roll back verifies the previous slot and atomically changes the isolated `active.json` pointer. Perform any live cutover under the operator's separate recovery procedure. Repeated backup/restore/rollback jobs use the same archive or job identity. Allow sufficient staging space for the source snapshot, verification copy and encrypted output. The host applies its own backup-media retention and key custody policy.

## Offline rehearsal for wholly absent module tables

When separately approved private SQLite snapshots of the same installation exist, the optional module_insert_only.py tool can rehearse adding explicitly allocated, wholly absent tables to a temporary copy. It does not connect to D1, perform a live cutover, overwrite existing rows or install source triggers/views. Both snapshots must already contain the same reseller_wallet_installation identity and be quiescent, locally owned, private files. The private manifest maps each source table to one named role ({"roles":{"example":{"tables":["table_name"]}}}; enumerate the complete source table inventory). Provide exact SHA-256 hashes of all three files.

    python3 tools/disaster-recovery/module_insert_only.py \
      /private/source.sqlite /private/target.sqlite /private/roles.json \
      /private/new-rehearsal example \
      --source-sha256 SOURCE_SHA256 --target-sha256 TARGET_SHA256 \
      --manifest-sha256 MANIFEST_SHA256 --new-table table_name

Repeat --new-table for the self-contained absent-table set. The receipt proves only local typed/schema parity and two rehearsal passes, and always states production readiness and remote apply authorization are false. Default output is the private receipt only; --emit-private-sql additionally writes data-bearing SQL with owner-only permissions for offline review. Never commit, upload or send that SQL. Existing target objects or mismatched ownership block the rehearsal. Actual D1 schema/recovery and publication require the usual separate approval. See scripts/test-recovery-module-rehearsal.py for entirely synthetic fixtures.

## Offline source-bundle qualification

An independently reviewed source mirror can be checked without using a deployment account, cloud bucket, working checkout or installed publisher. Provide a private full-history Git bundle v2 with exactly the candidate at HEAD, the independently recorded SHA-256, candidate commit, trusted ancestor and reviewed tree, plus explicit size/time bounds:

    python3 tools/disaster-recovery/source_bundle.py /private/release.bundle \
      --sha256 BUNDLE_SHA256 --candidate CANDIDATE_SHA \
      --baseline TRUSTED_ANCESTOR_SHA --tree EXPECTED_TREE_SHA \
      --max-bytes APPROVED_BYTE_LIMIT --timeout APPROVED_SECONDS

The tool copies and verifies the bundle in a new temporary bare repository, rejects thin bundles, foreign refs, hidden unreachable objects, wrong tree/history and invalid hash. It has no network transport, checkout, host installer, credentials, R2 write, publisher or cutover. Successful JSON reports content verification only; it cannot independently establish the trust of the supplied pins or authorize a release. Keep all source bundles private and separately review source-history confidentiality. See scripts/test-source-bundle-review.py for synthetic Git-only qualification.
