# Dashboard customer and issued-invoice snapshots — local review

This prerequisite is not a live dashboard route. It introduces no schema, provider calls, mutations, new credentials or UI. Existing dashboard counts and collection functions remain untouched.

## Customer Status

`readCustomerStatusSnapshot(db, actor, now)` returns a typed available result or unavailable reason. The partition is the ERP's exact `displayedLifecycle` logic including Pending, Active, Blocked, Inactive, Left, Free and Unknown (e.g. Personal or inconsistent legacy status). All percentages use the whole authorized nonarchived partition; a zero denominator gives null, not a fabricated percentage. Rounded percentages may not sum to precisely 100 because the actual counts are authoritative.

“Expiry date passed” is a separate measurement of Active/Active PPPoE customers with non-VIP eligibility and a valid recorded Dhaka calendar expiry date before today. Unknown date and unknown eligibility are separate, VIP excluded, and today's date is not past. This is only a date/eligibility observation: it does not assert current internet connection, unpaid invoice, grace-policy expiration, suspension or router command. “New this month” is also a separate overlapping creation-month count, using the current Dhaka receipt calendar; malformed/missing/future creation timestamps are marked unknown. Do not add either dimension to the lifecycle donut or change stored status.

## Billing snapshot

`readBillingPeriodSnapshot(db, actor, period, now)` uses a Gregorian YYYY-MM issued billing-period cohort (current or earlier). It retains actual invoice amount including recorded issued tax/discount components, never recalculates historical VAT or uses plan prices. Legacy missing period uses the existing Dashboard issuance-time fallback. Cancelled/archived invoices and archived customers are excluded. Total is not lifetime balance, calendar-month cash collection, or historic “as of” due. Later valid completed receipts allocated to this issued cohort are included at read time.

- Billed minor units: actual issued invoice amount, integral paisa.
- Collected minor units: recorded completed real receipts allocated to each exact invoice and customer (payment amount only); exclude provider-authoritative Sandbox and separate advance balance. Pending/reversed and wrong-customer allocations excluded.
- Discount minor units: existing valid applied receipt discounts, shown separately; not collected cash.
- Due minor units: current canonical `invoiceReportingDueSql`, including paid status with Sandbox provenance and genuine legacy paid handling.
- Due clients: distinct authorized customers with at least one paisa of reporting due in that selected issued cohort, not the all-time debtors list.
- Collection percent: integer-paisa reconciled per invoice before aggregating, then displayed as percent of actual billed amount. Only calculate when every invoice reconciles (billed = applied receipts + applied discounts + reporting due) and billed amount is positive. Legacy paid without recorded payment, overallocated or nonreconciled invoices give null percentage and reason; show recorded totals and reconciliation warning, never infer cash or force zero. Invalid monetary precision/range or malformed numeric data makes the monetary snapshot unavailable.

## Authorized scope and integration

Caller must authenticate the current installation staff session, enforce dashboard.view and existing cascade/card/route access, customers.view for lifecycle knowledge, and billing.view + dashboard.finance.view for financial snapshot; don't leak loader data behind hidden UI. The helper reuses the native raw/canonical assignment gate and dashboard scope-exemption pattern; raw/canonical drift or absent installation marker makes the snapshot unavailable. Scoped actors additionally require canonical verified installation router mapping, with Branch/POP and conflict exclusion. Unscoped local owners retain unassigned local customer rows, except explicit association to foreign managed routers. No global KV sharing or PII payload.

Use existing current dashboard authorization separately for the two snapshots. Each can independently show unavailable without hiding the other. These are current lifecycle and selected issued-period views only, distinct from the separate current-mapping receipt-date filter review. The UI must clearly label the cohort and display Unknown, expiry and New separately; an unreconciled snapshot must not show a misleading progress percentage. Before exposure, validate the actual loader and native PC/mobile/scope/theme behavior, query plans against synthetic representative volumes and exact linked drilldown predicate. No broader ledger link until cohort/scopes and totals match. The selected month is not a historic as-of report.
