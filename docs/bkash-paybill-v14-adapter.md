# bKash PayBill v1.4 receiver (default off)

This is a separate inbound bill-issuer adapter, not Tokenized Checkout or Nagad. It keeps the existing PayBill methods, payment/merchant settings, and Softify routing unchanged. It must not be bundled into the outbound Payment Proxy release.

| Operation | Exact application pathname | Method |
|---|---|---|
| Check Bill | /api/queryBill | POST |
| Bill Payment | /api/payBill | POST |
| Transaction Search | /api/searchTransaction | POST |

Each path accepts bounded multipart form fields or a flat JSON object of strings. It rejects duplicate and unknown fields. The required authentication triple is `UserName`, `Password` and `keyValue`; credentials are never accepted in URLs. If the provider's transaction-search profile omits the third field, agree on the exact merchant contract before registration rather than weakening this gate. `BillMonth` is MMYYYY. If more than one outstanding invoice matches, supply an unambiguous month. This release does not allocate partial or combined payments across months. Business status uses string `ErrorCode` and `ErrorMsg`; malformed/auth/transport errors also have non-success HTTP status. Confirm the merchant's actual error/retry behavior in sandbox.

When approved and routed, hosts may be `https://jupiterbd.net` and `https://erp.jupiterbd.net`; those are planned URLs, not activated endpoints. The Worker checks exact path and configured exact HTTPS origin. The apex website is independently hosted today. Do not redirect, bind the entire apex to ERP, or rewrite the request Host to bypass commercial license controls. Review exact-path edge routing preserving POST method/body and authentication, while leaving every unrelated apex request at the existing origin; explicitly authorize the correct installation for each host. No Cloudflare change is part of this commit.

## Configuration and safety

1. Apply only the additive `2026-12-17-bkash-paybill-v14.sql` and `2026-12-17-bkash-paybill-v14-review.sql` through the approved release process. Provision `BKASH_V14_VAULT_KEY` (32-byte hex Worker secret) independently of existing payment and proxy keys. An operator with tenant-wide Payments permissions may save v1.4 credentials in **Settings → Payments → bKash PayBill Outbound API**. It writes only the new isolated vault table and returns no secret. Saving does not enable ingress.
2. Configure the dedicated Worker bindings `BKASH_V14_ORIGINS` (JSON array of exact approved HTTPS origins), `BKASH_V14_MERCHANT_ACCOUNT_ID` (one existing verified and in-validity bKash PayBill account from the isolated installation DB), `BKASH_V14_ENVIRONMENT`, and final opt-in `BKASH_V14_INGRESS=explicit-v1`. There is no public or merchant-provided tenant selector. Existing exact branch/POP and merchant portal permission checks apply. Use provider-approved edge ingress limits, then test the Worker’s own bounded tenant rate and body limits. Do not use live credentials on sandbox. A sandbox requires a separately isolated DB and explicit `BKASH_V14_ISOLATED_SANDBOX=yes`; it cannot post a ledger item through this receiver.
3. Before enabling live payment, connect the separately tested `BKASH_V14_VERIFIER` service binding for merchant-authorized TrxId inquiry. Its fixed internal `/verify` operation must obtain independent evidence from bKash, report `verified: true` and `transactionStatus: "Completed"`, and bind the expected tenant, merchant, TrxId, customer code/ID, invoice/month, exact minor-unit amount and BDT. No checkout order ID is required from the provider; once verified, the ERP records a deterministic bookkeeping order and invokes the unchanged atomic settlement and guarded renewal engine. Success is returned only after durable settlement readback. Failed verification or unconfirmed posting queues one scoped review record for a matched invoice, without marking it paid. An identical retry may safely auto-settle after real verification; the row then leaves the pending list. The latest 100 pending items are visible to tenant-wide payment administrators. No new approval path is introduced. Use Transaction Search after a lost response. Protocol error/retry mapping must be validated against the merchant contract.
4. This patch includes no real host route, no merchant credentials, no actual verifier binding, no live activation, no changes to previously registered callback URLs, and no sandbox/provider calls. Before production, verify certificate/ingress and both registered host paths with approved real sandbox evidence, including response loss, rate limiting, multi-tenant denial, and concurrent TrxID replay. Never paste secrets or live callback payloads into chat.

## Local checks

- `node --test scripts/test-bkash-paybill-v14.cjs`
- `node scripts/test-bkash-paybill-v14-settlement.cjs` (real SQLite settlement and PPPoE queue, synthetic bKash proof)
- `node scripts/test-bkash-paybill-v14-settings-ui.mjs` (synthetic Chromium review and settings)
- `node scripts/test-phase1-api-baseline.mjs`
- `node scripts/test-mikrotik-pppoe-freeze.mjs`
- `node scripts/test-payment-logo-security.mjs`
- `npm run typecheck` and `npm run build`

## Release handoff

Keep ingress OFF while uploading and validating a new Worker version. Use the existing Cloudflare upload-only pipeline; do not use the repository's generic database/bootstrap command for payment migrations. Confirm the current production DB binding, capture a fresh D1 recovery bookmark, and rehearse these two additive migrations on isolated data before applying them. Do not touch Softify or existing merchant credentials. Verify the provider's registered callback paths, retry/HTTP semantics and live-equivalent inquiry in sandbox before opting in. Renewals are queued only when the existing router and billing guards permit; a real authenticated Router Agent acknowledgment is separately required to confirm service restoration. A Worker rollback does not rewind D1 or reverse a payment.
