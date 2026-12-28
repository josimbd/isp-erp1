# BTRC reporting — partial implementation, not ready for release

Base: 5478fa32e0f2456696eea292871d5beeff909890

This draft implements installation-scoped upstream access, server-side automatic buying price with explicit override, optional reporting-month dates, monthly/yearly/custom/lifetime upstream selection, CSV escaping and removal of fixed upstream branding and distribution-point defaults. The installation authority is checked against the existing singleton mapping; legacy upstream storage has no tenant_id. Non-administrator access is deliberately denied until a verified per-record Branch/POP scope exists. This is not a complete BTRC release.

Lifetime bandwidth sum is a sum of saved purchase records, not concurrent capacity. Custom date selection selects overlapping records and does not prorate saved amounts. Historical upstream records are not updated or deleted.

## Read-only findings
- Existing routes /network/accounting, /reports/btrc-dis, /reports/btrc-client-detail, /reports/btrc-upstream, /reports/btrc-ip-log, /reports/btrc-traffic-graph and /btrc/settings are registered; not proven dead. Keep accounting and log-control reachable. Duplicate navigation is not proof of unused routes.
- Live schema inspection confirmed customers, packages, config_options, btrc_upstream_records and btrc_dis_monthly_reports have no tenant_id. Do not invent columns or backfill historical ownership from request data.
- Existing DIS snapshots have a report_month key and historical retention of five years. Lifetime reporting beyond retained data requires separate verified preservation; do not fabricate older history.
- OLT/ONU/Switch dead links and unused tables/columns are not fully audited. No deletion candidate is approved.

## Release blockers
Remaining: six-entry navigation, downstream 15-column CSV and valid-client filtering, verified historical downstream snapshots, all PDF downloads/branding, full period semantics on remaining reports, report defaults/settings, router inactive transitions/polling guards and full tenant/RBAC review. Existing upstream import batches and export size bounds require regression testing. No production SQL mutation, migration, device operation or deployment authorized by this draft. Full QA and exact Main build required before merge/publish. Do not merge this partial draft.

## Micro-step 1
Consolidate existing authorized BTRC report links in the staff sidebar projection and align the legacy fallback labels/order. Existing route identifiers and working accounting/log-control routes are retained; no redirect is warranted for distinct functionality. Browser regression and saved visibility/permission coverage remain pending. No production writes.

## Micro-step 2
Upstream edit is append-only for purchase values: deactivate the original using a reserved source_file marker containing original metadata, then insert the corrected row in a single fenced D1 batch with audit. Delete only deactivates. Active and inactive history views are separate, including their CSV exports. No migration or production write was made. Existing source_file values must be checked for reserved-prefix collisions and regression tests must verify concurrent edits, audit rollback, historical totals, tenant fences and both themes before release. Historical audit retention alone is not the source of preservation; original purchase rows remain. No per-record Branch/POP access is granted by this step.

## Reconciled candidate (no publish)
See [BTRC_REPORT_SUITE_AUDIT.md](./BTRC_REPORT_SUITE_AUDIT.md) for the complete implementation and remaining source limits. The reserved marker, original source metadata, separate history view and nonce-fenced transaction are preserved. No production SQL mutation or publication occurred.
