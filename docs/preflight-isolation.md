# ERP module isolation and regression rules

Apply AI_RULES.md and existing owner approvals first. These review rules add no release authority.

## Ownership

| Owner | Allowed contract | Changes requiring joint review |
| --- | --- | --- |
| SMS | Pure templates and policy in app/lib/sms.ts. Server transport and credentials in sms-vault.server.ts. HTTP decisions in api.sms-send.tsx. | Every new send call, provider or status change. Never expose gateway credentials or the server vault to the browser. |
| Billing and Payments | Use existing invoice, approval, receipt, matching, settlement and outbox services. | Notification enqueue and retry changes require SMS and Billing review. SMS failure must not roll back a financial decision or consume an unrelated email attempt. |
| Auth | Session verification, RBAC, re-authentication, scoped reads, revocation and audit. | Cross-scope access, login handlers and token transport require Auth review. Staff sessions cannot grant provider consent. |
| MikroTik and PPPoE | Keep control, telemetry and transport ownership separate. Preserve v6 and v7, configured ports, API, API-SSL, REST, approved collector and agent paths. | Require explicit owner review for protected script, installer, UI, command and ACK changes. Keep read-only SNMP. No router library in SMS, Billing or a browser bundle. |
| Worker | Compose the existing services. Pass deployment policy from trusted bindings to the relevant dispatch service. | Changes to route selection, queue admission, tenant context or scheduler require owner review. No shared mutable runtime switch. |

## Enforcement

1. Keep the existing route and storage ownership. Use a typed function, an existing queue or an approved interface for another module. No new direct writes to another module's tables, no duplicate provider path, no financial action triggered by a delivery result, no new broad catch that converts failure into success.
2. Only the persisted Master value 1 enables SMS. Pass the deployment setting from the Worker, never the request body. Explicit deployment OFF vetoes all current dispatch callers. Preserve the existing isolated installation, role, consent, provider, service, approval, quota, masking, retry and idempotency requirements. A request already in flight cannot be recalled.
3. Resolve TypeScript imports with compiler rules. Use an explicit extension on ambiguous files. Keep the Customer Retention import pointed at api.sms-send.tsx. Do not import the old .ts placeholder. Do not log phone numbers or message bodies. Test actual user entrypoints through the adapter.
4. Load real pure modules for fixtures. Inject only named I/O doubles. Fail on unknown imports, callbacks, network and writes. Use VM modules with explicit globals. Test both successful and denied outcomes, including revocation after the first read. Keep synthetic data in memory or in a disposable directory.
5. Schema changes need an additive migration, idempotency and tenant-preservation tests, backup and recovery review. Never run all historical SQL files in lexical order. Migration history contains environment-specific and preview-only files.
6. The compiler guard compares the direct imports at classified boundaries, known SMS call sites, SQL fingerprints, variable names and the focused test list against scripts/preflight-reviewed.json. Review any added or removed edge and justify changed contracts with positive and negative tests. A moved file must keep its protections. Review indirect dependencies, computed calls, SQL ownership, permissions and runtime effects separately. The guard cannot prove all behavior.
7. Protect the workflow, scripts/preflight*, test files, reviewed manifest, package scripts and lockfile with owner review. For an approved change, inspect the difference between the existing manifest and the output of snapshot() in scripts/preflight-contracts.mjs. Change only the approved entries after independent review. Never regenerate unrelated fingerprints, remove a gate or update a frozen source hash to clear a failure.
8. Require the ERP preflight status on the protected branch in addition to current checks. Restrict direct pushes and bypasses. Keep the approved runner isolated with no provider secrets, production mounts, Docker socket or live service access. Use a reviewed same-repository branch for fork contributions. Disable automatic approval of untrusted workflow changes. A YAML condition alone cannot isolate hostile code.
9. Keep the independent QA manager and all canonical pre/post-build, exact SHA, approval, backup, restore and health gates. BUILD_ONLY runs the focused checks here. Full QA and post-build browser or Worker checks stay with their existing owners. No automatic publication, privileged runner fallback, Expo build or remote database command belongs in preflight.

## Owner update · 2026-12-22

The migration suite keeps 30 cases, including isolated restores and preservation checks. The owner retired the separate synthetic encrypted export and double-restore case. No QA-only GnuPG prerequisite remains. The real backup, restore verification, production CLI tools, permissions and release protections are unchanged.

Worker type generation normally uses the pinned Wrangler CLI. During BUILD_ONLY only, an identified Cloudflare API connection failure emits a warning and requires fresh bindings and runtime declarations via Wrangler's local type generator. Local generation, malformed configuration, authentication failures, ambiguous network failures, React Router type generation and TypeScript diagnostics remain blocking. No new live probe or provider credentials are used. Setting ERP_STRICT_QA=1 or switching to FULL_QA restores strict behavior.
