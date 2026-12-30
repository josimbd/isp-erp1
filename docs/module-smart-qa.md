# Module-based developer QA feedback

The ordered rollout requires full QA for every code-bearing PR. This review does **not** enable selective PR qualification. The full selected inventory, existing Build, TypeScript, authorization, schema, browser, security and publisher gates remain unchanged. The independently approved exact-full-PR tree proof is the only possible Main regression reuse path; this module feedback cannot create or replace it.

The existing planner continues to emit `heavy=true` for code-bearing PRs. An internal PR with exact current merge parents can additionally report the module and reviewed dependencies and prioritize those existing mandatory selected checks, without removing a single group or creating an extra browser job/artifact. Unknown ownership, a shared or security-sensitive change, new/deleted/renamed paths, changed file mode, schema/migration/DDL change, unresolved import graph, untrusted base or event identity all leave full QA and original ordering intact. Documentation-only paths continue under the existing documentation policy.

For faster **local, non-release developer feedback**, commit the reviewed changes in an isolated development checkout, use locked dependencies and the repository's required Node 22 Linux environment, and provide an explicit ancestor commit SHA:

```sh
node scripts/smart-test.mjs --plan-module <full-base-sha>
node scripts/smart-test.mjs --run-module <full-base-sha>
```

The first command reports related fixture names only. The second refuses unknown or non-module scope, runs actual fast preflight and unique related non-browser fixtures with a temporary home and a restricted non-secret environment, and refuses execution in GitHub Actions. Browser fixture suggestions use the established canonical browser evidence workflow separately; no new ad hoc browser lane or publication. Review-only unconnected fixture exceptions are not promoted just by being listed in a plan. Never use these commands as full release qualification, or against production data, devices, payments or messages.

| Module | Representative owned paths | Related regression areas |
| --- | --- | --- |
| Billing | billing, invoices, payments, ledger | money, settlements, client lifecycle, monitoring, SMS, networking |
| SMS | SMS management/logs | consent, simulation, dispatch, receipt, events, OTP |
| MikroTik | router workspace | PPPoE, agent compatibility, client scopes, OLT, billing |
| OLT/SNMP | OLT dashboard | collector, optics, switch, MikroTik, dependent customer lifecycle |
| HRM/Attendance | my attendance | staff, kiosk, salary, geofence, billing |
| Inventory/POS | inventory POS | stock, SKU, transfer, tenant and financial links |
| Bandwidth | buy/sale | money, access, billing |
| Client/POP | Add/Edit client | roster, provisioning, billing, SMS and network |

The reverse-import graph follows shared consumers conservatively; cross-module dependencies close transitively. Example actual SMS management scope: 8 local non-browser fixtures, no browser fixture. Other modules can have substantially larger dependency sets; no measured CI time reduction is claimed since mandatory CI remains full. Prioritizing known affected fixtures can surface related failures before unrelated selected checks.

After the ordered rollout, selective PR QA would require a separate owner-approved review: prove dependency/mapping coverage and mandatory core+relevant test execution, fail closed on unknown/schema/shared changes, retain canonical evidence and explicitly forbid issuing a full-PR tree proof for partial QA. This branch contains no hidden toggle or automatic activation for that future policy.
