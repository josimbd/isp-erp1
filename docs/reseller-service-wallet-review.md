# POP and reseller service-debit review

Base: the new repository's reviewed Main source. Existing wallet configuration, recharge/funding, commission, postpaid credit and expiry, clawback, balance history and Branch/POP scope remain authoritative.

## Proposed control

- Under the existing Branch Funding & Wallet editor, an unrestricted administrator with the existing settlement-settings permission may turn a particular enabled POP/reseller wallet's automatic service debit ON. The new setting is OFF by default; its operational detail is hidden when OFF. A scoped authorized POP user can see only that POP's enabled wallet and recent entries. Existing funding and financial history remain available under existing permissions independently of the new toggle.
- A paid client activation or one full package-term extension from the existing authenticated staff Edit form uses the saved package wholesale (buy) price in integer paisa. POP override, branch override and global inheritance match the existing package tariff model. An explicit enabled reseller wallet takes precedence over the POP wallet; no double posting. Free/personal/VIP and pending clients do not debit.
- The additive SQL objects use the existing installation identity and wallet ledger, not a duplicate balance store. The activation trigger is inside the customer insert or lifecycle change, and the staff Edit renewal inserts a debit request inside the same D1 batch as the expiry update. The existing ledger credit ceiling and credit expiry triggers are authoritative. Explicit existing minus-create/renew permissions are retained. Missing tariff, invalid expiry, known mapping conflict or insufficient balance aborts the mutation.
- The immutable ledger reference is a customer/package/expiry service period key. Repeating the same entitlement does not debit again. The next term is calculated from the prior expiry or today's existing Asia/Dhaka billing calendar, with the saved package duration; arbitrary multi-term manual extensions must be reviewed separately. No historical backfill. Reconfiguration does not rewrite old charges. Use existing auditable recharge/correction tools, not deletion.
- Disabling the existing wallet automatically disables the new service-debit policy. Turning the new toggle OFF does not erase history or alter legacy wallet/commission behavior.

## Deliberate review limits

This is a manual service-debit model. The existing verified provider tariff settlement already allocates the wholesale amount to the wallet; mixing both models can debit the same service twice. The feature refuses enabling while provider tariff merchant mappings exist, or changing that merchant configuration while the feature is ON, and rejects customer activation/renewal with existing verified tariff history. This conservative separation is installation-wide until the provider/ledger reconciliation is reviewed. Existing bKash/Nagad/other gateway code, real money flows, verified provider receipt renewal, scheduler, frozen PPPoE controls and normal payment settlement behavior are unchanged. A provider-specific or other non-Edit renewal integration and a standalone reseller portal-specific history view remain separate work; a scoped POP user uses the existing Branch/POP wallet page. No claim of live service provisioning, payment acceptance or all channel renewal enforcement is made.

## Evidence

The existing wallet suite exercises its actual migration and new transaction policy in isolated SQLite: OFF/pending cases, effective tariff, authorization, reactivation replay, full-term renewal, credit constraints and credit expiry, two competing debit transactions, immutable entry, invalid mapping, explicit reseller priority, and provider-mode conflict. Actual shared client creation helper and staff Edit handler using synthetic fixture check insufficient-credit rollback, funding, activation/renewal/retry; actual Wallet loader/action check unauthorized POP, write permission and OFF projection. Existing form regression suite and focused package tariff tests, production Typecheck, source privacy and all 67 frozen PPPoE boundaries pass. No production data, migration apply, real payments, SMS, or network calls were used.

The SQL extension is review-only. Rehearse against the exact current D1 schema and owner-approved recovery plan; verify existing wallet/account and package mappings, permissions, deployment and the release migration manifest before enabling. No new customer columns are introduced. To stop the behavior immediately, turn the policy OFF using authorized existing wallet settings; retain the ledger and additive objects. Revert app code only once policies are disabled. Do not delete history to roll back.

## Module A incremental gap review (local only, after #9 comparison)

Exact reviewed Main `ced2353260672f63ecde53bde0982483984c4d0c`; existing draft #9 `04667ca32b29139bae2a6985b26f64b802785b7b`. Local reconciliation commit `225e4d7f1386ebaa59603cd2dc2aa65adedf9d97` (no remote merge). This delta **edits the unapplied draft #9 migration**, not any applied migration; if #9 has been installed, stop and prepare a separately qualified forward-only compatibility migration instead. No provider, real payment, router, cloud or production D1 changes.

| Requirement | Current evidence / action | Remaining gate |
|---|---|---|
| Branch/POP/MAC/BW reseller identity, funding, expiry, ledger | Existing reseller wallet installation singleton, wallet/entry tables, credit triggers, direct POP permissions, package tariff inheritance, clawback and reversal | Standalone reseller portal identity has no proven wallet-view grant; never infer from customer names/current POP |
| Fixed/percentage reseller buy rate | New opt-in policy modes: existing package buy default, per-wallet fixed paisa per service period, or integer basis points of configured effective package sell price. Reject missing/invalid tariff or cost above sell. Actual debit + immutable price snapshot committed atomically | Existing central tariff merchant workflow uses its own invoice snapshots; do not combine competing debit models |
| Credit/idempotency/lifecycle | #9 activation/paid transition + exactly one staff Edit renewal in same transaction; existing prepaid/postpaid/expired-credit DB triggers authoritative. New global service-cycle ref uniqueness prevents charging a second owner after POP change; new service-cycle entry and its price snapshot are immutable; existing legacy ledger operations and old protected prefixes remain unchanged. Direct POP admins cannot change policy | Other expiry/renewal paths (provider, scheduler, bulk, direct state workflows), package change mid-cycle/proration, wallet transfers/reassignment settlement require explicit reviewed policy; no blind charge |
| Payment commission | Original verified auto-settlement trigger posts legacy percentage exactly once per wallet/reference; existing tariff snapshot splits main merchant profit or local merchant wholesale debit, preserves prior invoice rate and retry. Real synthetic tests pass | Central event bus BILLING_PAYMENT_SUCCESS already handles validated receipt delivery/cache and includes manual settlement; a new posting listener would duplicate or invent financial effects. Manual/admin refund/receive-cancel/reassignment requires reviewed contract, finance and wallet linkage; bKash V2/Nagad checkout explicitly refuses tariff/wallet scopes. No gateway/webhook changes |
| Reconciliation/refunds | Native scoped ledger derives read-only status from stored settlement/receipt and tariff snapshots; reversal, duplicate wallet reference, missing/unknown proof/amount mismatch are review flags. No receipt, ledger or historical record rewritten | Automatic refund/compensating wallet entry would require exact approved refund outcome, correct original wallet/merchant linkage, debt/credit policy and one atomic idempotent financial/audit transaction. Do not rely on a generic reversed flag or auto-credit unknown provider outcomes |
| Router provisioning | Existing customer creation commits D1 before native authorized PPPoE provisioning; staff Edit commits before queued sync. Existing network failure messages retain saved profile/unknown status. New debit evidence is explicitly financial only, not proof of router activation | Verified router command/receipt correlation per service-cycle, definite failure versus unknown and approved exactly-once compensation/reconciliation are not available consistently. Do not patch frozen RouterOS flows or retry an unknown outcome; no auto-compensation enabled |
| Visibility/RBAC | Existing worker module gate + authorized wallet route. Per-wallet auto debit OFF default, no scoped projection/charge while OFF; unscoped authorized admin settings only. Scope tests, native desktop/phone UI use existing theme | New policy cannot safely follow later central module-grant revocation inside customer D1 trigger. Central-managed enable requests therefore HOLD until a trusted entitlement synchronization fence is implemented. Owner-standalone review only |
| References | CodePagol presents wallet credit, upfront/deferred commission and webhook architecture; IdrisKulubi describes payment lifecycle and analytics. Only feature architecture reviewed, no copied code, credentials, styles or live traffic | Public README descriptions do not prove operating correctness |

### Verification and integration

Use reviewed Node 22 Linux and matching locked dependencies, local synthetic DB only:

```sh
python3 scripts/test-reseller-wallets.py
python3 scripts/test-package-tariff-flows.py
node --experimental-vm-modules scripts/test-customer-nid-form-actions.mjs
CHROMIUM_PATH=/path/to/approved/headless npm run test:wallet-service-browser
node scripts/preflight.js --bail
```

The migration is additive on existing wallet tables/new #9 review objects only, not customer table columns. Verify zero pre-existing reserved `service-cycle:*` rows (not just duplicates) with an owner-authorized aggregate-only check, and check the exact D1 plan hash, provider-mode exclusion, all mandatory CI and verified recovery before any merge/deploy. No automatic replay or delete during rollback; disable service-debit policy first (separate existing wallet ledger histories remain), keep appended evidence, reconcile unknown fulfillment manually. TypeScript and native browser verification are local; no production release approval claimed.

Reference architecture: [CodePagol](https://github.com/CodePagol/ISP-Mikrotik-Billing) and [IdrisKulubi](https://github.com/IdrisKulubi/ips-software).

The native wallet browser fixture is registered in the existing mandatory Browser job and writes its four original viewport screenshots and metrics to `artifacts/client-roster`. The existing compact 30-day verified report retains them and rejects missing or incomplete wallet outcomes; capacity limits are unchanged.

### Unapplied migration correction: scoped immutability

The reviewed migration guards only newly reserved `service-cycle:*` ledger references and related price evidence, including attempts to rename a legacy reference into the reserved namespace. Before-insert guards also reject conflicting reference/ID and evidence composite-key/rowid replacements even with SQLite recursive triggers OFF. Native same-period activation and renewal retries remain successful through the existing absence predicate; legacy operator `INSERT OR IGNORE`, settlement and prior clawback/return/reversal guards remain unchanged. The prior draft's unconditional update/delete guard was unnecessarily broad. No draft migration has been applied to production; stop if that assumption changes. The release must reject any pre-existing reserved rows rather than overwrite, delete or invent a debit/evidence record.

### SQLite compatibility

The exact-owner restriction remains in the correlated WHERE predicate; ranking uses only the inner wallet scope prefix. SQLite 3.46 (Python 3.13) cannot resolve the former correlated outer alias inside ORDER BY. Tests exercise exact reseller priority, POP fallback when its policy or wallet is disabled, unrelated reseller exclusion, no matching enabled owner, and unchanged price and ledger evidence on older and newer SQLite. The previous draft failed on SQLite 3.46 before activation, including with policy OFF.
