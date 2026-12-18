# JupiterBD ERP — Payment Settlement rollout

Read /AI_RULES.md before any code change.

## Routes
- Settings > Payments: /settings/payments (per-gateway Auto / Manual selector; admin edit)
- Billing > Payment Settlements: /billing/payment-settlements
  - Pending manual payments
  - Auto-settled history
  - Rejected
- Legacy customer payment entry and approvals remain at existing URLs. No active merchant, RouterOS or telemetry credentials are rotated.

## Source of truth and zero-data-loss design
- Existing payments, invoices and finance_ledger_entries stay authoritative.
- Additive D1 migration: migrations/0137_payment_settlement_migration.sql.
- New payment_settlements rows uniquely reference existing payments.id. The original payment ledger, customer data, invoices, gateway reconciliation statements, history and audit are preserved.
- No existing settled payment is re-created or changed by the migration.
- Gateway modes default to **manual**: bKash, Nagad, Rocket, SSLCommerz, Manual Send Money, Cash.
- Previous manual payment records are surfaced through the existing payments table, so a new table is not a parallel ledger.

## Manual Settlement
- Requires login and the billing.collect permission.
- Non-admin reviewers must have matching Branch / POP scope and unambiguous customer-to-router mapping. An unmapped or conflicting customer is denied; it is never assigned a guessed branch.
- The person who entered or received the payment cannot approve or reject it.
- Approval requires an active Finance Account whose account_name matches the payment method (e.g. bKash, Nagad, Cash).
- Successful approval atomically transitions the existing payment, recalculates invoice status, makes an idempotent finance ledger entry and writes an audit + settlement decision.
- Reject never posts money to the ledger. Both endpoints require same-origin staff requests.
- The button is deliberately labelled **Approve Settlement (review ON)** because approval **must not automatically override** a manually disabled PPPoE account, account security restriction or unverified router status.
- After approval, use the existing versioned Router Agent ON/OFF control only after confirming the account is eligible. Do not present a Pending Sync as an acknowledged live ON state.

## Auto Settlement availability and merchant webhooks
- The configuration selector exists, but this repository's api.pay action explicitly rejects client-claimed online payments pending provider verification. The repo's Payment Gateway Requirements also requires merchant-signed callbacks and independent server-to-server verification.
- **Do not enable automatic financial settlement from unsigned callbacks, customer-entered TxIDs or browser redirects.**
- PaymentSettlementEngine.processIncomingPayment is a fail-closed private integration boundary pending real merchant-specific verification adapters; no new public webhook route or merchant URL is created by this update.
- A future adapter must verify merchant account, gateway order, invoice, customer, BDT amount, transaction ID, status and replay/idempotency before invoking this engine. Verify provider integration in sandbox before any live merchant activity.
- If merchant callbacks are served by a separate Cloudflare Worker or an external platform, they must be audited and connected explicitly; do not silently replace their URLs or credentials.
- An Auto mode choice never grants an unauthenticated user the ability to mark an invoice paid.

## Known scope limits
- Encrypted merchant credentials, checkout order validation and real bKash/Nagad/Rocket/SSLCommerz callback adapters are **not implemented in this repository**. The mode selector does not by itself activate any merchant.
- Fully automatic PPPoE restoration after payment is **not enabled** because the current billing and network state model must first distinguish billing-origin suspension from operator-imposed manual OFF and confirm a RouterOS ACK.
- End-to-end provider sandbox testing and live POP/branch mapping validation are still required before a production go-live.
- Existing network monitoring and CCTV FIFO storage are separate features; no customer or accounting records are eligible for telemetry cleanup.


### Ordinary Daily Bill Collection — proposed owner-approved role exception (2026-12-11)
The ordinary `/api/payments/approvals` route allows authenticated Admin and Super Admin to approve their own pending collections, including selected bulk approvals. Manager and other staff retain independent review and assigned scope. Self-rejection, transfer/reassignment/refund, assigned unmatched receipts and the separate canonical gateway settlement engine retain their existing independent review. The scoped review context is inserted and removed within the same atomic payment batch; the database checks the current active staff role and exact selected pending identities. Review the targeted trigger replacement and verify fresh and existing database schemas before activation. Never change payment history to bypass a reviewer restriction.
