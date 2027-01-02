# Stage 1B control-plane pricing, quote and receipt review
This four-file supplement depends on Stage 1 terms helper at Main 5605357b.
The manifest does not include this SQL. No production migration or route is
authorized. The default is OFF even in the review helper; its explicit mode
is isolated-review-v1, not a shipping feature flag or binding.

Immutable policy revisions hold plan version, tenant override, exact price,
currency and bounded discount configuration. The newest explicit OFF
override masks the issuer default. The SQL guards version monotonicity and
quote scope (same subscription, unpaid invoice, same price/currency, current
plan and policy, no existing order). The application prepares a read-only
quote/hash from authoritative database rows, not browser price or objects.
It does not create an invoice or authorize a principal. Both must be done
by the existing Access membership/owner PIN boundary in a later integration.
No arbitrary dynamic duration can enter PayBill using the legacy order
creator: a new hold trigger refuses orders for review quotes only. The
existing legacy invoice/order/receipt path is unchanged. Actual verified
receipt calculation is only a review helper; the input evidence must come
from existing authenticated merchant verifier and durable outbox, NOT user
input. The receipt helper does not prove authenticity itself.

The current settlement assigns Date.now() after verification rather than a
provider-verified paid timestamp; the existing durable outbox has no quote
hash/term evidence and lives in ERP DB while the quote and receipt belong
to separate CONTROL_DB. Wiring dynamic terms into that callback without
a qualifying provider timestamp contract and durable atomic quote reference
would risk incorrect renewal or double charge. Keep the hold. Next separate
review must approve an additive quote-reference outbox/receipt extension,
canonical hash verification and server-only verified payment moment (or
explicit owner approved acceptance-time policy), CAS existing expiry and
same order/receipt on replay, all redelivery timing and reconciliation.
Review quotes should never be inserted against live invoices now: the
hold is intentional and no migration is applied. No payment provider call.

The registration grant table has a unique tenant/issuer/service and
registration proof digest but an unconditional insert HOLD. The current
registration flow lacks independently verified OTP, actual isolated
resource admission and provisioning receipts. A later reviewed authority
must tie proof to immutable registration request, eligible active issuer
plan/current free policy, tenant/installation assignment and no prior free,
trial, paid or unpaid subscription; apply atomically without fabricating
payment. This review does not activate even one subscription.

Owner approval required before adding either schema to any manifest or
removing either hold. No legacy license, first-party exemption, ERP expiry
gate, main Worker, provider, registry, route, UI or auth change. No push.
Node 24 only available; canonical Node22 exact integrated QA remains HOLD.
