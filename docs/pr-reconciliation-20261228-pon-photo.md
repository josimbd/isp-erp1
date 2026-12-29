# Source PR #965 portrait metadata and #888 PON overview

## #965 (historical tip 534f48b7fd57eb9f266e615f5e0b09c62aee4f5f)

The current three roster views already share the newer authorized `RosterPhoto` implementation: private fetch with initials fallback, accessible dialog, wheel/pinch/keyboard zoom and close-focus restoration. Existing current-stage browser and private object scope tests cover it. The old portrait CSS and duplicate preview component are not copied over the owner's newer layout.

A real Online Monitoring loader fixture reproduced an invalid legacy storage pointer being advertised as a usable photo. Client, Billing and Monitoring now project only nonempty pointers in the existing private customer namespace. Billing skips all photo-key lookup when the published customer name is hidden or denied. The other lists already had published-layout permission gates. A separate actual private document-route fixture reproduced a head-office session snapshot retaining access after a scope assignment committed: the existing key lookup now also checks that the authenticated head-office actor has no current assigned scope. Normal authoritatively scoped actors use the existing customer scope; no storage path, NID audit, object bytes or customer row is changed.

Existing synthetic actual loader, billing, private document and protected-source tests are the evidence. The newer owner-approved portrait sizing remains unchanged.

## #888 (historical tip 650366150a4092dd6300ca3a19ad6191d676d31c)

The current OLT dashboard already uses the tenant's scoped hardware inventory and distinguishes saved ONU state, connector evidence and PPPoE status. It lacked an OLT-aware saved PON filter; a real SQLite loader fixture also reproduced future timestamps and out-of-order samples distorting the reported verified total. Restored a PON filter using only authorized configured PON IDs, preserving one unified search and all existing filters. Invalid or foreign PON IDs fail closed. Fresh counts take the latest nonfuture sample per device/ONU identity, and future connector/customer timestamps are not treated as current evidence.

The current collector can store raw ONU observations outside D1. Full per-PON fresh cross-transport observations and verified subscriber correlation (including managed-only hardware) require a separate bounded read model on the actual configured transport; old legacy-only D1 drilldown is not copied or presented as live proof. Existing saved PON rows, measured status and current layout remain distinct. No new schema, hardware commands, real information, router change or external API call.

The actual `test-olt-pon-review.cjs` SQLite loader plus rendered JSX assertion is called inside the existing route error-boundary suite, not a new workflow. Rollback is the review commit only; no production mutation.

## Exact Master CI repair

Master #1144 at `ec235b810b7415a3f963b2264e6612c89f7e7f12`, run `52224736375`, failed one of 79 preflight entrypoints: standalone collector test expected `running` but the genuine capacity guard returned `paused`. The log does not contain disk percentages, so the precise runner condition is not asserted. The existing test was coupled to the ambient runner filesystem capacity.

The existing test now controls only test-child `statfs` metadata for its two isolated disposable paths. The actual agent, filesystem reads/writes, actual loopback UDP and authenticated HTTPS, capacity policy, license, audit and restart/ACK flow are exercised. It must first pause at a synthetic low capacity, then resume only after capacity recovers; all former assertions remain. No collector shipping code, production threshold, runner storage, secret, test selection or gate is changed. The full local collector dual-mode suite passed with both capacity states and actual standalone/cloud paths.
