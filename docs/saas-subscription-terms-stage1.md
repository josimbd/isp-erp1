# SaaS subscription pricing and duration — Stage 1 review

Source: josimbd/isp-erp1 exact Main 5605357b (tree
4947ad05d0435d0685696f71870e2f45def73a80). This isolated arithmetic
change does not create another subscription engine or activate registration,
payments, an expiry lock, a migration or a deployment.

## Existing authority reused

- Control-plane worker, service plans, subscriptions, invoices, PayBill
  orders, verified payment receipts, receipt triggers, no-charge access
  ledger and audit remain authoritative.
- Existing calendar arithmetic in subscription-access.mjs and the existing
  commercialRenewalEnd wrapper in saas-paybill.server.ts calls one shared
  UTC helper. Legacy monthly/yearly and 1–366-day trials retain their existing
  valid behavior and admission constraints. Existing receipt routes retain
  all payment authentication, merchant scope, outbox and idempotency behavior.
- The new term/quote helpers are not exposed to a route. They do not grant
  access or attest provider verification. A future server-side caller must
  admit the same authenticated tenant/order and load authoritative policy,
  never trust browser price, discount, tenant, plan or policy revision.
- Calendar month/year duration clamps to the target month's last day without
  iteratively changing the anchor. Days/weeks are elapsed UTC days; no
  guessed 30-day months. Paid renewal starts at max(verified paid time,
  recorded current expiry); no hardcoded renewal-count cap. Technical limits
  are exact JavaScript safe-integer minor units and representable timestamps.
- Discounts use revisioned owner configuration, integer minor units or
  basis points, strongest eligible nonstacked rule, deterministic tie-break,
  rounded down to minor unit. A fixed discount cannot make a payable amount
  negative. Zero totals require separate approved no-charge review, never a
  manufactured receipt. Existing plan IDs and customer data stay untouched.

## Additive SQL design (NOT approved migration; no execution)

The existing control-plane schema stores billing_cycle monthly/yearly,
trial_days up to 366, and saas_subscription_access has a 366-day constraint
and immutable triggers. Arbitrary registration durations must not bypass or
rewrite that ledger. The new scope would be staged as isolated companion
records only after owner approval of exact SQL, D1 Time Travel checkpoint,
synthetic migration rehearsals and the existing release checks.

Proposed records and constraints:

1. **saas_subscription_terms_versions**, immutable owner-configured versioned
   policy. Composite identity:
   issuer_tenant_id, service_id, plan_id, scope_kind (PLAN or TENANT),
   subject_tenant_id, policy_revision. Exact existing plan FK
   (issuer_tenant_id, service_id, plan_id) -> saas_service_plans and validated
   plan_revision. Tenant scope FK to saas_tenants. Global PLAN scope uses
   subject_tenant_id=issuer_tenant_id; TENANT scope is an explicit authorized
   override. Store enabled default OFF, currency, monthly_price_minor
   (nonnegative integer safe range), free_enabled default OFF,
   free_unit (day/week/month/year), free_quantity positive safe integer,
   owner-approved discount_rules_json (bounded array; exact server validation),
   owner actor and timestamp. Immutable UPDATE/DELETE trigger. Reject
   mismatched issuer, tenant, plan revision, duplicate policy revision,
   stale owner writes, and unauthorized controls.
2. **saas_subscription_terms_heads**, same composite identity without
   revision, current_policy_revision FK to the immutable version; compare-
   and-set revision and audit on actual write. Explicit tenant override takes
   precedence over approved plan default. No implicit price/default or paid
   provider selection. Only unlocked Master System Hub, fresh action
   authorization and exact license-authority scope can change policy.
3. **saas_subscription_renewal_quotes**, immutable snapshot associated with
   exact tenant invoice (tenant_id,invoice_id) -> existing saas_invoices
   and unique request/quote ID; include issuer, service, plan ID, plan revision,
   policy scope+revision FK, term unit/quantity, months, currency, monthly
   price, base, selected discount rule, discount amount, payable amount,
   quoted/expires timestamps, canonical snapshot JSON+SHA256. CHECK integer
   safe range and payable>0 for the payment path. Insert guard proves
   invoice/subscription/plan/issuer scope, exact currency/amount and current
   policy version at quote creation. The invoice/quote must be created
   in one guarded transaction; no user can edit an issued quote. Receipt
   retries use the immutable snapshot rather than recalculating current price.
4. **Registration-specific no-charge grant**: existing no-charge ledger cannot
   accept >366 days without a table/trigger rebuild. Do not weaken this
   constraint. A strictly scoped future companion grant ledger must be
   unique per tenant/issuer/service for the direct FREE registration only,
   tied to the authoritative verified registration/provision request and exact
   current free-policy revision, existing subscription FK, expiry, actor
   and immutable audit. Guard against any prior registration/free/trial or
   paid subscription history and existing unpaid/provider order; require
   qualified tenant/resource assignment and verified registration proof.
   Apply active/expiry only through one guarded D1 transaction. No payment
   receipt, outbox fabrication, provider callback or arbitrary extension.
   Exact grant DDL/trigger awaits the existing OTP/provision identity design
   and explicit schema approval; until then the free helper is arithmetic only.

Paid settlement wiring phase: load immutable snapshot using existing
authenticated PayBill order/merchant and exact tenant+issuer+invoice,
compare verified provider amount/currency and validated provider payment
timestamp; compute exact renewal end using authoritative previous expiry.
Retain existing durable verified outbox, unique transaction references,
tenant+invoice receipt uniqueness, previous_valid_until CAS and atomic
receipt trigger. Include quote identity/hash in an additive immutable
outbox/receipt evidence extension if needed; a retry must reference the
same order, snapshot and provider proof. A stale/late or ambiguous invoice
with received funds requires explicit reconciliation, not discarded funds
or a second automatic payment. No existing receipt/history is edited or
deleted. Existing invoice, grant and settlement routes remain untouched
until full integration and approved schema.

## Later UI/provisioning integration gates

- Extend the existing PIN-protected System Hub CommercialLifecycleWorkspace
  for revisioned pricing and free-duration controls, no new Master menu or
  duplicate engine. Existing authority/session/tenant/PIN fences and audit
  remain mandatory. New signed action approval if needed, not a broad
  browser token.
- Ordinary ERP Software Payment view: same authenticated tenant only;
  owner/admin/staff may see monthly amount, next due date, payment status,
  history and Pay Now default enabled (never license keys or controls).
  Quote chosen duration on server and show exact discount/total; do not
  grant payment management or other ISP access to staff. Reuse existing
  receipt and provider controls. Preserve logo/Light/Dark/responsive styles.
- Own ISP subscription lock is a **separate approval**. First-party
  commercial-license exemption remains permanent and untouched here.
  A future separate internal subscription gate needs explicit auth/payment/
  unlocked owner Hub recovery allowlist and ordinary route/API tests, no
  automatic internet billing/PPPoE/collector mutation or fake lock/payment.
- Direct FREE registration requires existing authority tenant registry,
  new verified OTP challenge and actual isolated resource reservation/
  provisioning proof (no demo). Existing /install token, signed license,
  empty migrated DB checks and optional Quick Setup are reused via a
  server-authorized provisioning flow. No manual key/customer exposure.
  Install current world-country metadata with verified dataset provenance,
  editable IP-derived hint and shared tenant location hierarchy/manual
  fallback. No paid geolocation API. Target 2–3 minutes is unverified until
  measured actual isolated provisioning; no production registration now.
- One primary code repo, separate Cloudflare accounts, D1, secrets and
  protected commercial release workflow. No duplicate automation/engine,
  schema application, provider call, registration, or live deployment in
  this patch. Full exact integration QA and separate approval required.

## Verification

Targeted local synthetic tests use Node runtime available on executor
(v24.24.0; pinned Node22 not installed here). The existing PayBill fixture
uses actual encrypted merchant/authenticated callback logic and SQLite
isolated databases, with no live providers. Existing control-plane fixture
covers pending-only registry, catalog, access and tenant isolation. The
focused helper tests include calendar edge cases, revision/scope binding,
discount/overflow guards, exact amount/currency, zero/no-charge hold.
