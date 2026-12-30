# Dashboard receipt period and current Branch scope review

This is a **local review prerequisite**, not a connected Dashboard filter or a release. The existing Dashboard loader and all current cards remain unchanged.

## Smallest useful first panel

Show receipts received during a user-selected, inclusive Dhaka date range for the currently verified, mapped customer population. Label All as "All currently mapped authorized clients", not all historical company receipts. Branch means the customer's current verified router-to-branch assignment; it is not the branch at payment time. POP-only accounts with no Branch stay in All. Unmapped, inactive-router, archived, ambiguous or foreign-managed router data is excluded; these are coverage limitations, never inferred zeros. Leave current whole-installation financial totals where they already are. No historical attribution may be reconstructed from a mutable customer mapping.

Route integration must first authenticate the staff session and enforce dashboard.view, the existing billing/finance permissions and cascade/card grants, and customer/network metadata access before showing branch names, parsing or querying receipts. A hidden control cannot be the only authorization guard. Use the selected, configured safe range bound (helper enforces 366 days maximum as a safety ceiling); omit the branch parameter for All. Invalid/duplicate dates, future periods, reversed bounds and disallowed IDs must be rejected, not silently reset to a broad view. A DB/schema fault is Unavailable, not zero.

Use the helper with the exact existing Dashboard receipt definitions and sandbox provenance:

```ts
const filter = parseDashboardHistoryFilter(url.searchParams, now, allowedHistoryDays)
const scope = await readDashboardHistoryScope(db, authenticatedActor, filter.branchId)
const receipt = await db.prepare(`SELECT COALESCE(SUM(p.amount+COALESCE(p.advance_amount,0)),0) AS total
 FROM payments p LEFT JOIN customers c ON c.id=p.customer_id
 WHERE lower(p.payment_status)='completed' AND NOT ${sandboxPaymentSql("p")}
 AND date(p.payment_date,'+6 hours') BETWEEN date(?) AND date(?) AND ${scope.customerSql}`)
 .bind(filter.from,filter.to,...scope.bindings).first()
```

This receipt-date expression matches the current Dashboard/Daily Collection Dhaka calendar policy. The helper rechecks current persisted raw and canonical scope on every receipt query, even if the actor had been unrestricted at selection time. The selected branch is intersected, never used as authorization. Branch metadata is derived only from the same authorized verified current mapping. Don't put actor/branch-specific reads in the existing unrestricted Dashboard KV counters.

## Data fence matrix

| Existing source | Time basis / meaning | Safe integration decision |
|---|---|---|
| `app/routes/_index.tsx` todayCollection, `provider-payment-history.server.ts` sandboxPaymentSql | Completed real receipts on Dhaka receipt date | Scoped period receipt panel first |
| Dashboard invoiceBalances, monthly billing histories, Zone collection | Issued billing-period cohorts; includes later receipts up to now | Separate billing-month cohort label; no historical as-of due without actual cutoff evidence |
| Dashboard total due, unpaid/expiry, client connection/lifecycle counts | Current real outstanding, current state / now-plus-three days | Retain independent Today/Now status; don't change from a historic date selection |
| `getDashboardStats`, live router presence/OLT/switch/optical; `cacheLayer.ts` | Current authorized telemetry, freshness and global summary generation | Keep Now, avoid cache cross-scope; no extra router polling |
| Registrations / problem tickets | Creation date and actual statuses are different measures | Historical created-count only after scope/predicate checked; present pending status remains Now |
| POP funding expenses and `currentSales` | Current month, separate authorized records | Separate review: use own scope and explicit issuance/posted date, no assumption of customer mapping |
| Pending approvals, customer change requests, task/attendance | Operational action queue / current workflow | No historic status inference; use existing assignment and entitlement checks |
| Legacy stock | No independent verified Branch ownership in the Dashboard | Do not display company totals when branch filter is selected; leave existing unfiltered authorized state |

## Existing native filter paths and prerequisites

- `customers._index.tsx` derives branch/POP options from authorized visible customers and `CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL` (active router, installation marker, conflicting-device/foreign-managed exclusion). Use this canonical mapping and `STAFF_CUSTOMER_SCOPE_SQL`; no direct trust of URL IDs or legacy stored branch name.
- `src/core/cacheLayer.ts` `unrestrictedDashboardScope` checks the raw and canonical assignment tables, not role name alone. Current Dashboard billing SQL rechecks raw scope inside the read.
- `daily-collection.tsx` already supports daily/monthly/year/custom and a Dhaka receipt calendar with sandbox exclusion when selected. It does not implement a matching general Branch selector and uses legacy role-only adminScope. Do not reuse that exemption or link the period total to a broader ledger. A drill-down requires a separate review to apply the same verified predicate, distinct receipt-date parameters, equal totals/pagination and export rules. `api.reports.tsx` has the analogous legacy role shortcut.
- Nothing here claims system-wide branch switching: device, staff, POP wallets, payment, and inventory have different ownership models. Keep their existing authorized module-specific filters.
- Transaction-time branch / historical status require immutable evidence of assignment or state as of that time; absent evidence, show present scope only. This prerequisite has no schema migration.

## Required next integration tests

Actual loader and native PC/mobile BN/EN normal/dark: role/cascade/card OFF denial before DB reads; branch options scoped, direct URL denied without choices leakage, direct POP remains included in All, same selected population in detailed receipts, valid zero vs unavailable; date presets round-trip, inclusive Dhaka boundary, sandbox/partial/advance/refund rules remain canonical, archived/unmapped/foreign/conflicting markers fail closed, no stale scope after reassignment and no shared KV; filtered period never changes live/current cards. Verify actual authorized drilldown and exports with equal predicate and totals before enabling links. No real payment/provider/collector action. This patch only qualifies the parser and scope predicate through the shipping native modules in isolated SQLite.

## Native dashboard integration
The selected receipt report adds 31-day Dhaka calendar controls and current verified branch scope. It uses completed receipt amount including advance and excludes sandbox receipts exactly like the native daily total, while deliberately narrowing to currently mapped, unarchived authorized clients. It is not a replacement for the existing financial cards or historical invoice balance. Invalid branch/date selection has no financial result and must be corrected explicitly. Refresh Live revalidates stored dashboard data only and performs no additional router commands.
