# ISP automation master task — incremental release and remaining work

This candidate extends the existing ERP architecture. It does not create a parallel event bus, replacement billing stack, new OLT receiver, or second BTRC collector. The production schema, payment webhooks, RouterOS templates, and installed collectors are unchanged.

## Scope of this candidate

- Read-only scheduled router health monitoring has a five-second overall transport deadline, propagated to its existing API/API-SSL, REST and SNMP paths. Manual device operations retain their configured/previous timeouts. The three-failure circuit, storage-authoritative tenant/device key and one cross-isolate recovery probe remain in place. Synchronous parent cancellation no longer strands a poll or counts against device health.
- The existing tenant-scoped Event Bus and persisted receipt dispatch jobs remain the single composition boundary. New regression coverage verifies that a slow consumer does not prevent another consumer from starting. Payment acceptance and external send/activation are not made into speculative client-side success.
- Dashboard and module-health aggregate cache fills use the request execution context where available. Only validated, non-sensitive metadata counts may use stale-while-revalidate for up to 120 seconds, after the existing D1 generation/scope check. Presence, device and optical values retain their existing freshness requirements. No finance records, subscriber data, credentials or personal authorization decisions enter the shared cache. Scoped staff bypass it.
- Attendance, monthly collections, network readings and the deferred overview render behind independent widget error boundaries. A retry remounts only that widget; it does not replay a mutation. Existing card positions, permissions, theme tokens and sidebar remain unchanged.
- The new tests run in the existing reliability and module-event suites. Existing dashboard, wallet, OLT and collector suites are retained, not duplicated.

## Existing architecture and remaining gaps

| Area | Reuse now | Outstanding (separate review/implementation) |
| --- | --- | --- |
| Core | `src/core/circuitBreaker.ts`, `eventBus.ts`, `dispatch.server.ts`, `retryQueue.ts`, `cacheLayer.ts`, `idempotency.ts` | Other external adapters need audited read/write timeout policies, including unknown payment outcomes; no global 100 ms performance claim. Expand route/widget containment and lazy loading only with route regression evidence. |
| Dashboard | `app/routes/_index.tsx`, shared shell, card preferences and theme | Exact new toolbar, two-donut/12-KPI arrangement and further drill-downs are a separate visual change; coordinate with the active dashboard release. Do not infer unavailable metrics or optimistically confirm a financial mutation. |
| POP | `reseller_wallets`, `reseller_wallet_entries`, `reseller_wallet_installation`, Branch/POP scopes, `app/routes/reseller-wallets.tsx` | Existing percentage/credit/verified settlement functionality is not proof of per-package fixed buy rates or automatic activation/renewal deduction. Design an atomic, idempotent, effective-dated tariff and ledger extension; review existing payment triggers and migration approval first. |
| OLT | `collector/olt_snmp_worker.py`, `scripts/olt-snmp-readonly-collector.mjs`, `app/routes/api.olt-collector.tsx` and existing inventory and vendor profiles | Verify OIDs/scale/status for exact model and firmware before enabling polling. Extend canonical collector and UI if necessary, not a duplicate five-minute poller. No live optical readings are claimed. |
| BTRC | `packages/portable-log-agent/forensics.mjs`, `disk-policy.mjs`, `app/routes/btrc-log-control.tsx` and existing scoped forensic jobs | Preserve retention, legal hold, backup, active file, disk identity and configuration safeguards. No unrestricted `rm`, independent FIFO cron, or live log deletion. Validate measured search performance on an authorized synthetic archive. |
| Database | Existing D1 migrations and indexes | No schema changes here. Inspect the actual schema and query plans before introducing any tenant/POP composite indexes; do not infer that an existing installation-owned legacy table has a `tenant_id` column. Existing approved D1 100-column and bind limits apply. |

The suggested external repositories are references, not imported implementations. This candidate uses only the ERP's own compatible source; the external projects' compatibility/licensing has not been independently verified.

## Validation and deployment

Use the repository-supported Node 22 Linux runtime and existing preflight:

```sh
node scripts/preflight.js --bail
node --test scripts/test-reliability.mjs scripts/test-module-events.mjs
node --experimental-vm-modules scripts/test-dashboard-scope.mjs
node scripts/test-dashboard-card-targets.mjs
npm run typecheck
npm run build
```

No D1 migration, new binding, new Cloudflare Build or collector installation is required for this candidate. Do not run a remote migration merely to release it. For subsequent separately approved schema changes, verify the exact account, tenant database, migration ledger and D1 recovery bookmark; validate the migration locally and follow the existing sole authorized production migration/publisher path. Never apply all outstanding migrations to production speculatively.

Existing, separately authorized OLT host readiness procedures are documented in `docs/OLT_SNMP_READONLY_COLLECTOR.md`:

```sh
# On the approved, provisioned host: read-only prerequisite check only.
bash scripts/oracle-ubuntu-olt-preflight.sh
# Installer is for a separately approved new installation, NOT this release.
# sudo bash scripts/install-oracle-ubuntu-olt.sh
```

The existing portable NAT log agent installer is `packages/portable-log-agent/install-ubuntu.sh` (Node 22, systemd, secure ERP-provisioned enrollment; see package prerequisites). Do not run it on an active collector to force a new release. Do not enable a new polling schedule, rotate credentials or delete real logs before separate operator authorization and exact host checks.

Local tests and preview are not production qualification. Full exact-head CI, safe merge/main checks, D1 recovery evidence, verified unique publisher, and 100% correct live Worker traffic/health are still necessary before production activation.
