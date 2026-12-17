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

1. Apply only the additive `2026-12-17-bkash-paybill-v14.sql` through the approved release process. Provision `BKASH_V14_VAULT_KEY` (32-byte hex Worker secret) independently of existing payment and proxy keys. An operator with tenant-wide Payments permissions may save v1.4 credentials in **Settings → Payments → bKash PayBill Outbound API**. It writes only the new isolated vault table and returns no secret. Saving does not enable ingress.
2. Configure the dedicated Worker bindings `BKASH_V14_ORIGINS` (JSON array of exact approved HTTPS origins), `BKASH_V14_MERCHANT_ACCOUNT_ID` (one existing verified and in-validity bKash PayBill account from the isolated installation DB), `BKASH_V14_ENVIRONMENT`, and final opt-in `BKASH_V14_INGRESS=explicit-v1`. There is no public or merchant-provided tenant selector. Existing exact branch/POP and merchant portal permission checks apply. Use provider-approved edge ingress limits, then test the Worker’s own bounded tenant rate and body limits. Do not use live credentials on sandbox. A sandbox requires a separately isolated DB and explicit `BKASH_V14_ISOLATED_SANDBOX=yes`; it cannot post a ledger item through this receiver.
3. Before enabling live payment, connect a separately tested `BKASH_V14_VERIFIER` service binding approved for this merchant. Its fixed internal `/verify` operation must check independent provider evidence (not trust the submitted payment body), and return a verified existing internal order bound to tenant, merchant, exact TrxId, customer ID/code, invoice ID/month, amount in minor units, and BDT. The receiver never submits credentials to the verification service. The existing atomic settlement service still enforces verified live order, merchant scope, auto/manual mode, and uniqueness. A confirmed success is returned only after canonical settlement readback. A replay gets success only for the same persisted receipt, customer, amount, and specified month. No verifier, mismatched order, pending manual settlement, or uncertain result never returns `ErrorCode: "200"`. Use Transaction Search instead of resending after a timeout.
4. This patch includes no real host route, no merchant credentials, no actual verifier binding, no live activation, no changes to previously registered callback URLs, and no sandbox/provider calls. Before production, verify certificate/ingress and both registered host paths with approved real sandbox evidence, including response loss, rate limiting, multi-tenant denial, and concurrent TrxID replay. Never paste secrets or live callback payloads into chat.

## Local checks

- `node --test scripts/test-bkash-paybill-v14.cjs`
- `node scripts/test-phase1-api-baseline.mjs`
- `node scripts/test-mikrotik-pppoe-freeze.mjs`
- `node scripts/test-payment-logo-security.mjs`
- `npm run typecheck` and `npm run build`
