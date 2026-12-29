# ERP performance audit – review only

Reconciled on verified Main `0462f163448738f893f23d47aa8acd1bee90e9fb` (tree `79b7ef3188499dcd3cbb3bde38f76355f9bd21eb`). Original audit measurements below were from predecessor `ab2424f0da844140c54781f611f8f39ddb27fc71`; subsequent current-build verification is reported separately. No older app or workflow code was restored.
No production request, D1 query, configuration, secret, deployment or migration was issued. This draft does not modify application behavior, UI or workflow gates.

## 1. Parallel checks

The four heavy jobs in `.github/workflows/fast-erp-checks.yml` (client-roster-browser, security-and-billing, network-and-mobile, dashboard-and-billing-regressions) already have no mutual `needs` dependency; they are independently eligible after the existing routing gate. `validate.yml` independently qualifies PR Build. `preflight-check.yml` deliberately gates the reusable smart workflow and the exact-tree evidence job waits for both. The selected checks currently precede full QA within `smart-test.yml`; module-routing review is a separate PR so the production safety dependencies are not changed in this branch.

The exact public repository now uses owner-approved standard free ephemeral `ubuntu-latest` Linux x64 for safe QA only. All four heavy jobs run independently after the existing core/selected gate; actual #3 hosted full QA and proof completed, and same-tree reuse was hard-disabled for that rollout; the later CI release optimization now permits authenticated identical-tree Main regression reuse only, with security and canonical checks retained. Physical Oracle/local runner and privileged production jobs remain held. Parallel capacity, cache eligibility and queue timing are not guaranteed. Given four heavy-job durations j1…j4, the theoretical four-slot wall time is max(j1…j4), rather than sum(j1…j4). No additional runner or paid service was enabled here.

## 2. Cloudflare preview availability

**Blocked / not enabled.** The earlier audit found the production Worker connected to the old source and the new repo connection/autofill denied. This review does not change or verify an active production connection, automatic build or preview setting. No preview is activated here; the later owner-approved native release path remains a separate controlled activity. The existing Wrangler preview config references separate D1, KV and R2 names/IDs from production, but that does not demonstrate resource existence, per-branch isolation, safe secrets, auth, or synthetic-only data. The same configured preview resources may be shared across PRs, which is not isolation.

A future separately approved setup must authorize the GitHub app specifically for this repo, use a dedicated synthetic Preview-only resource set with a per-preview isolation/reset policy, prevent cron/outbound payment/SMS/router/device activity and deny production credentials. Use a restricted preview access policy and verify a safe exact-head preview using an approved runner and quota. Only then permit the official integration to post a verified preview URL on the matching PR; no fabricated URL, native deployment command or activation of the production Worker. Per-PR automatic Cloudflare Preview Builds are not activated or claimed by this review. No preview link is claimed here.

References: https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/ and https://developers.cloudflare.com/workers/previews/get-started/ .

## 3. Bundle splitting / build measurement

React Router route modules are already split; heavy dependencies are imported only as needed (OCR in CustomerKycOcr/nid-slot-ocr, ExcelJS in ui-files.client, XLSX/PDF.js in client-import-files.client, ZXing in inventory-label.client and Leaflet in nms). Runtime module imports and server-only code remain untouched. The new `npm run audit:built-bundles` inspects the actual React Router build manifest and verifies the heavy spreadsheet, PDF, barcode and map chunks are not initial dependencies of login or dashboard.

Local locked npm install: 481 packages, about 1 minute, Node 24.24.0, clean temporary Linux checkout. One isolated minified Vite build: client 59.21s, SSR about 63s, 128.15s total. Production output checks passed (600 files, 494 fingerprinted static assets). This is a local build, not a hosted CI pass. No before/after build time reduction was measured; static caching targets browser repeat requests rather than compilation.

| Route | Initial manifest JS/CSS files | Raw KiB | Per-file gzip estimate KiB |
| --- | ---: | ---: | ---: |
| Login | 39 | 2267 | 526 |
| Dashboard | 37 | 2428 | 568 |
| Client list | 54 | 2639 | 619 |
| Billing list | 52 | 2639 | 618 |
| Client import | 36 | 2264 | 524 |
| Inventory POS | 37 | 2273 | 527 |
| NMS | 37 | 2326 | 543 |

These are manifest-derived local file sizes, not browser waterfalls or Cloudflare transfer measurements. Source audit confirms lazy imports and build evidence confirms optional chunks absent from login/dashboard preload. Largest optional chunks: PDF worker 1242 KiB raw, ExcelJS 918 KiB, PDF 490 KiB, XLSX 488 KiB, ZXing 407 KiB. The shared `use-ui-language` chunk is 1019 KiB raw / 235 KiB gzip; root CSS 436/69 KiB; SSR-generated combined CSS 881/144 KiB on disk. The shared dictionaries and broad CSS are next targets. They need a separate careful locale/SSR hydration and appearance regression review; disabling immediate Bangla/English translation or forcing unrelated chunks into one vendor bundle is not safe. No speculative dictionary rewrite or forced manual chunk config.

## 4. D1 source index and pagination audit

Read-only repository index declarations: customers 7 (status, box, normalized import identifiers and NID partial lookup), invoices 5 (customer, status, customer/billing-period uniqueness, period/status, delivery token), payments 5 (date, invoice/date, unique reference, entry/date, receiver/date), sms_logs 4 (tenant/create time, tenant/provider/created, tenant/recipient/created, tenant/status/created), system_logs 2 (category, level). These are distinct explicit declarations across schema and migrations, not all indexes actually installed in production; implicit constraints and external migrations may add others.

- Client List: `getCustomersPaginated` and scoped SQL pagination; regular page size up to 1000, explicit `all` path unbounded up to matched count.
- Billing list: database `ORDER BY … LIMIT ? OFFSET ?`; explicit Show All override remains unbounded. Bulk actions remain capped. Cross-list receipt enrichment is chunked at 90 IDs.
- Client Monitoring List: SQL pagination, 10/25/50/100, separate count and page, compatible batch enrichment.
- Daily Collection: pagination with explicit `all` option. Settlements cap 200, client-history cap 500. SMS API default 50/hard 100; union KPI aggregation is separate from paged rows. Explicit user workflows and report/export behavior remain untouched; controlled large-list caps/keyset redesign are follow-up review items.
- Most list queries include date functions, normalization or leading-wildcard searches. A plain status/date index is not a guarantee the optimizer can use the exact filter.

`npm run audit:local-query-plans` inventories source declarations and examines three candidate indexes solely in a disposable in-memory SQLite database with 100,000 synthetic rows per table. All queried result sets remained identical. Example measurements from one run (median ten local warm executions, not production D1):

| Shape | Existing plan | Candidate plan | Median ms before → after |
| --- | --- | --- | --- |
| Customer status/archived filter | Table scan | Partial normalized status index | 0.590 → 0.058 |
| Customer payment profile date-sort | Sort-index scan | Customer/date/id index seek | 50.169 → 0.012 |
| Staff SMS rate limit | Category-index scan | Category/staff/time seek | 20.377 → 0.013 |
| Invoice billing period/status | Existing covering index | No change needed | Not compared |

These are simplified fixture shapes, not production workload benchmarks, and do not prove complete loader performance. Candidate indexes are deliberately not installable migrations. Before a future production index PR, read-only catalog and exact EXPLAIN QUERY PLAN with representative synthetic distributions must check existing indexes/duplicates, write overhead, D1 quota, installation isolation, long-running queries and approved recovery. No database schema changes were made here.

## 5. Safe HTTP cache

The production output guard checks both source and built `_headers` and rejects unversioned content or copied public files in the Vite `/assets/*` namespace. Only content-fingerprinted build assets receive `Cache-Control: public, max-age=31536000, immutable`. The custom rule detaches the prior header before setting it, preventing conflicting directives. Fonts, logos, OCR files, installation downloads and static HTML retain their revalidation behavior. Authenticated Worker SSR, menus, settings, financial, customer and device data keep the existing `no-store` security response and authorization checks. Menu publication checks current revision and tenant menu state using D1; the source explicitly disallows shared-KV published role visibility and branding. No permission or UI settings data is cached here.

Repeat views on the same release can avoid revalidating up to the unchanged 37 dashboard manifest assets (568 KiB estimated compressed JS/CSS on cold load); browser memory/disk cache determines actual savings, so no measured latency or percent improvement is claimed. Cache-busted assets get a new hashed URL on release. Existing mutable paths continue to revalidate. The postbuild guard and four synthetic cache policy cases passed. Attempted local Wrangler runtime header check could not start because the execution environment denies `uv_interface_addresses`; production response headers are not verified. After approval and deployment, verify hashed asset cache, mutable file revalidation and authenticated responses no-store from the actual host.

Reference: https://developers.cloudflare.com/workers/static-assets/headers/ .

Review gate note: the prior base had privacy findings (`.github/scripts/release-checkpoint.py` email-shaped value and `AI_RULES.md` private constitution source); the upstream correction resolved those findings. The existing full source privacy scan passed on the rebased draft. This draft does not edit or bypass the privacy scanner. Every current app-affecting change still requires full mandatory CI before merge; no test reuse or production deployment is performed.

## Current reconciled candidate verification

On the reconciled Main candidate, a clean locked install under checksum-verified Node 22.24.0 (484 packages), local Vite client/SSR compilation (157 seconds, excluding the full CI suites), actual production-output guard (600 files, 494 content-fingerprinted assets), and route-manifest audit all passed. Current login/dashboard initial JS/CSS gzip estimates remained 526/568 KiB; the optional spreadsheet/PDF/barcode/map files did not preload. The four synthetic cache cases, source privacy (2221 tracked entries), 67 frozen source boundaries, and identical-result in-memory query-plan comparisons all passed again. No production latency or cost improvement is claimed; the two local build times are not comparable performance benchmarks. Full automatic mandatory CI and actual deployed HTTP response verification remain required.

The three standalone review utilities are explicitly executable through package scripts (including `npm run test:static-cache-policy`); the preflight orphan guard remains unchanged. No runtime dependency or lockfile change.
