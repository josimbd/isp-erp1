# Module-based smart QA (review)

Only an internal PR targeting main with existing, clearly owned module files may use the selective plan. Git diff compares the full reviewed base with the exact checked-out merge revision. A second diff detects additions, removals, renames and mode changes. An incomplete base, failed diff/import graph, unknown path, shared file, auth/tenant/credential boundary, schema, workflow or dependency change runs the complete gate. Manual and merge queue events and code-bearing main pushes remain full release qualification; the existing exact full-PR tree proof must not be issued for selected QA.

The planner traces reverse imports through the existing TypeScript module graph. Shared consumers force full QA; known cross-module consumers pull in their applicable suites. The independent check lanes may run concurrently after canonical preflight, but the final required workflow waits for every selected result. Fork PRs cannot execute code on owner-managed runners. No production access, credentials, router or customer mutations, external SMS or payments are allowed.

For each PR, even an ordinary documentation-only PR, core safety remains blocking: source/privacy and module/preflight contracts, synthetic schema/migration and login/auth/tenant tests, exact TypeScript and build, built Worker login/navigation. Documentation-only PRs skip unrelated heavy integration tests; documentation-only main changes do not trigger a release build. All code-bearing main changes still require full QA unless a valid exact-full-PR proof under the existing approved reuse policy exists. A module-only PR does not qualify for that proof.

| Module | Representative paths | Related fixture groups |
| --- | --- | --- |
| Billing | billing, invoice, payments, finance, ledger, payment providers | money, settlements, receipt/POP scopes, client activation, SMS/MikroTik and cross-list browser |
| SMS | sms-management, api.sms-logs | consent, dispatch, receipt/events, logs, simulation and OTP |
| MikroTik | api.mikrotik.workspace | PPPoE, router agent/frozen guards, transport, Client POP, OLT and browser |
| OLT/SNMP | network-olt-dashboard | collectors, optics, switches, FIFO, MikroTik and browser |
| Attendance/HRM | hrm-my-attendance | kiosk, salary, geofence, staffing, billing and browser |
| Inventory/POS | inventory-pos | stock, SKU, transfer, tenant scope, financial links |
| Bandwidth | bandwidth-buy | money, buy/sale, access and billing |
| Client/POP | customers.new | client roster and scope, provisioning, billing, SMS and browser |

Actual existing-path graph samples: SMS management and SMS log routes select 8 non-browser fixtures and no browser lane; OLT dashboard selects 41 non-browser and 5 browser fixtures; Inventory POS selects 43 non-browser and 4 browser fixtures; Billing and dependent client routes select 82 non-browser and 9 browser fixtures. The mandatory core gates are additional. Unrelated full browser/security/network/dashboard lanes are not scheduled for these selective PRs. Exact duration depends on runner availability and the applicable tests; no measured CI wall-clock improvement is claimed before an actual qualified run.

The review contains no application or database changes. Enablement requires normal review, required branch checks, and owner approval. Revert this CI-only change to restore the original all-module PR route. No deployment or real data is part of the qualification.
