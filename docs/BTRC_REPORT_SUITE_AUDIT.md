# BTRC report suite: read-only source audit

Base: verified `main` 5478fa32e0f2456696eea292871d5beeff909890 (2026-12-25 Asia/Dhaka).

## Existing navigation and compatibility

The sidebar had separate BTRC report and accounting links inside Report, plus a BTRC settings shortcut under master settings. They are consolidated in the rendered staff projection, preserving the saved route keys and visibility of each authorized route. The old /network/accounting and /btrc/log-control routes remain reachable from the existing IP Log / Settings pages and must **not** be removed. Bookmarked /reports/btrc-client-detail.csv, /reports/btrc-ip-log.csv, .xlsx and .print remain compatible. The single new report export resource delegates to the existing three report loaders and keeps their independent permissions; it does not duplicate data queries.

| menu | current route |
|---|---|
| BTRC Monthly DIS Report | /reports/btrc-dis |
| Upstream | /reports/btrc-upstream |
| Downstream | /reports/btrc-client-detail |
| Traffic Graph | /reports/btrc-traffic-graph |
| IP Log | /reports/btrc-ip-log |
| Settings | /btrc/settings |

## D1 schema (no migration)

The reviewed migrations define installation-local tables with **no tenant_id** in customers, btrc_upstream_records and btrc_dis_monthly_reports. The authenticated installation identity is cross-checked against the existing reseller_wallet_installation singleton before BTRC access. Current downstream rows use the existing Branch/POP customer scope; scoped staff cannot access whole-installation upstream and historical snapshots lacking verified per-row scope. Router/IP/graph reads retain scoped router authorization, including direct POPs.

| BTRC table | source references | disposition |
|---|---:|---|
| btrc_local_archive_policy | 3 files | used by local archive policy and related tests |
| btrc_accounting_router_settings | 9 files | used by settings, collection and report readers |
| btrc_dis_monthly_reports | 4 files before additional tests | historical snapshot generation, reading and retention |
| btrc_upstream_records | 2 files before additional tests | existing upstream purchase report and export |

No BTRC table is established unused by the source audit. No route/table is deleted. A source reference count alone is not a production usage measurement. Upstream removal is a reserved source_file inactive marker with nonce-fenced transactional audit and preserved source metadata; edits append corrected rows and never overwrite original purchase values. Active and inactive history filters remain distinct. Read-only production aggregate collision count for the reserved marker prefix was zero before reconciliation (owner agent verified); no row contents were retrieved. Upstream editable defaults use a separate tenant-keyed settings record; no defaults are forced into older rows.

## Report semantics and exports

- Downstream excludes invalid/future activation dates and owner-confirmed synthetic customer ID+client_code pairs. The historical bKash ERP test cohort is payment-test eligibility, not proof of synthetic identity; it is never used for blanket exclusions. No customer test flag exists in the verified schema. Default exclusions are empty until explicitly confirmed in BTRC settings. Newly generated DIS snapshots apply the same designation and valid activation before the selected month ends; existing snapshots remain immutable.
- Monthly DIS selects immutable saved monthly evidence; yearly, custom and lifetime aggregate the retained snapshots. Multiple months represent subscriber-month records and summed qualifying session counts, not deduplicated unique lifetime subscribers. Custom dates select intersecting full archived months, not invented partial-month evidence.
- Existing five-year collector retention and archive retrieval limit remain unchanged; lifetime means retained available evidence, not all history outside retention.
- Exact requested CSV field names/order for Upstream and Downstream; unknown division and connectivity are blank rather than invented or derived from an unrelated field. The canonical monthly billing amount is exactly the stored tariff (customer monthly_bill / package price override); the VAT localization settings are draft-only and there is no persisted net/gross breakdown. New reports leave the net selling-price field blank unless the installation administrator explicitly confirms all stored tariffs are VAT-exclusive in BTRC Settings. Never subtract an assumed VAT rate or change historical snapshots. UI/PDF warn when net price is not certified; exact CSV column order stays unchanged, with a response header and export audit indicating certification. Bandwidth is the recorded package speed; distribution point uses the recorded server or box/zone topology fields. Missing values stay blank. Other legacy CSV formats retain their recorded fields. Formula-like text is escaped; numeric values remain numeric.
- Each report has CSV and PDF attachment exports, with verified published white-label identity (company name/address/helpline, installation organization name fallback, no vendor default) in PDF headers. No remote logo fetching. Dependency-free bounded PDF uses standard Courier and reversible Unicode code-point escapes for text unsupported by that font; the UTF-8 CSV retains the original glyph text. Existing IP Log browser print/XLSX remain available. Bounded exports refuse overflow rather than silently truncate.
- Traffic PDF includes a monospaced RX/TX daily bar graph with a common measured-throughput scale followed by the recorded day-level evidence table. It does not imply a complete utilisation total. Graph sharing and router scope are still enforced. Existing IP Log's 24-hour time window and 1,000-record limit are unchanged.
- Synthetic tests do not contact production D1, collectors, routers, or payment services.

Actual production row contents were not downloaded, and no D1 write, migration, router configuration, history rewrite, merge or deployment occurred. Full exact-commit CI and owner-controlled publication remain mandatory.

Follow-up: Traffic PDF graph uses the exact filtered evidence, no missing-date interpolation; tests assert scale, invalid values and graph/table PDF content. Traffic view adopts shared surface/text tokens, and downstream loader returns only the displayed cells and row ID rather than all selected source columns. Existing 15-column/export/router implementation is retained. New exact-head TypeScript/build and regression results remain unverified at push time; no merge, production writes or deployment.
