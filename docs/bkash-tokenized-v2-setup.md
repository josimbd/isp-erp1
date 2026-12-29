# JupiterBD ERP — bKash Tokenized Checkout Without Agreement (V2)
**Review candidate — not released.** Base: cee93216c9400c83a67b1cae1428df964b9ad1c6. PayBill v1.4, Nagad, Payment Proxy and Customer Portal are not replaced. No Production or real customer Sandbox payments were performed.

## ১. আলাদা পরিবেশ
এই পরিবর্তনের জন্য GitHub feature branch/isolated preview ব্যবহার করুন। Production Worker বা database-এ এখন কোনো command চালাবেন না। Cloudflare-এর আলাদা Sandbox preview Worker-এ **আলাদা test D1/KV bindings** এবং synthetic staff/client data ব্যবহার করুন; পুরোনো PayBill/Nagad variable, routes ও proxy অপরিবর্তিত রাখুন। Production D1 binding-সহ preview ব্যবহার করবেন না।

Sandbox preview-তে নিজস্ব HTTPS hostname (valid SSL, TLS >=1.2) দিন। সঠিক sandbox app key, secret, username ও password Worker Secrets হিসেবে যোগ করুন, plain-text source, git, screenshots, logs, browser JS, chat বা wrangler config-এ নয়। bKash-এর ইমেইলের credentials এখানে পুনরাবৃত্তি করা হয়নি। Secret-গুলো আগে শেয়ার করা হয়েছে বলে নিরাপদে rotate বা reissue করতে চাইলে bKash-এর সঙ্গে যোগাযোগ করুন।

| Variable | Sandbox preview | Production (শুধু পৃথক অনুমোদনের পরে) |
|---|---|---|
| BKASH_V2_ENVIRONMENT | sandbox | live |
| BKASH_V2_ENABLED | true | false until approved |
| BKASH_V2_BASE_URL | https://tokenized.sandbox.bka.sh/v2/ | bKash supplied official production URL |
| BKASH_V2_API_HOST | tokenized.sandbox.bka.sh | bKash supplied official API hostname |
| BKASH_V2_APP_KEY | secret | separate production secret |
| BKASH_V2_APP_SECRET | secret | separate production secret |
| BKASH_V2_USERNAME | secret | separate production secret |
| BKASH_V2_PASSWORD | secret | separate production secret |
| BKASH_V2_TOKEN_ENCRYPTION_KEY | independently generated 64 hex characters, secret | different independent secret |
| BKASH_V2_CALLBACK_ORIGIN | preview HTTPS origin, no path | approved ERP HTTPS origin |
| BKASH_V2_CHECKOUT_HOSTS | comma-separated exact approved Sandbox checkout hostname(s), confirm with bKash | exact approved production checkout hostname(s) |
| BKASH_V2_AUTH_STYLE | confirm raw or bearer with bKash (documentation examples differ) | confirmed style |
| BKASH_V2_EVIDENCE | true | false |
| BKASH_V2_LIVE_APPROVED | **unset** | explicit-v2 only after separate written permission / official onboarding |
| BKASH_V2_MERCHANT_ACCOUNT_ID | **unset** | existing verified **V2-specific** live merchant row ID |

To generate a unique encryption secret locally: `openssl rand -hex 32`. Do not lose or rotate the key without planning how to retain the token cache and rate limit. Environment selection is deployment-owned, not a browser-controlled parameter. Separate settings rows, token scopes and transactions apply to Sandbox and Production. Never move Sandbox cached token or merchant data into Production.
Cloudflare Dashboard → Workers & Pages → isolated testing Worker → Settings → Variables and Secrets. Add the five V2 credentials and encryption key as secrets (do not paste into source). No new D1 database is required for Production; use the existing ERP DB binding only after approval.

## ২. Migration (isolated test only)
Prepare the current ERP schema and synthetic test fixtures on the preview D1 first; then run the additive migration against the local/test database:
```sh
npx wrangler d1 execute <isolated-test-database-name> --local --file=migrations/2026-12-20-bkash-tokenized-v2.sql
```
For actual isolated remote preview, only after verifying that it resolves to the separate test database and obtaining approval for test operations, use the preview's named test binding and `--remote`. **Do not execute against isp-erp-db or a production database now.** Six V2 tables, indexes and a V2-only refund trigger are created using IF NOT EXISTS; no existing data, routes, schema or indexes are deleted or altered. This named migration needs explicit inclusion in the approved migration/release procedure; it is not auto-applied by this candidate.

## ৩. API mapping and checkout flow
Settings → Payments → bKash → Tokenized Checkout V2. PayBill retains its own link. The independent V2 page offers a verified connection test, on/off mode controls, demo invoice, Create, Query, Search, refund and redacted evidence. 
All API admin operations are same-origin JSON POST and require tenant-wide payment settings permission; callback GET requires the stored random callback path key, signature hash, payment ID, status and configured origin, plus provider verification. Customer create requires an authenticated client session, exact customer code, matching owned invoice, server-read outstanding amount and permitted merchant scope. Existing Customer Portal source is not edited; the separate future live checkout entry is `/client/pay/bkash-v2`.
 
| ERP route POST except callback | Purpose |
|---|---|
| /api/payments/bkash-v2/connection | Cached token grant/refresh; token never returned to browser |
| /api/payments/bkash-v2/settings | Isolated enable/disable; live binding and explicit confirmation required |
| /api/payments/bkash-v2/demo | Admin-only Sandbox synthetic invoice |
| /api/payments/bkash-v2/create | { customerCode, invoiceId, amount } |
| /api/payments/bkash-v2/callback/:nonce | bKash callback GET (no browser-triggered Execute endpoint) |
| /api/payments/bkash-v2/query | { merchantInvoiceNumber } |
| /api/payments/bkash-v2/search | { trxID } (owned, verified transaction only) |
| /api/payments/bkash-v2/refund | { merchantInvoiceNumber, approvalId, amount } (Sandbox only) |
| /api/payments/bkash-v2/refund-status | { merchantInvoiceNumber, approvalId } |
| /api/payments/bkash-v2/history | Isolated transaction history |
| /api/payments/bkash-v2/logs | Redacted Sandbox Request/Response JSON, newest 100 |

The V2 path is /v2/tokenized-checkout/; grant and refresh use auth/grant-token, auth/refresh-token. Create sends one callbackURL; successCallbackURL, failureCallbackURL and cancelledCallbackURL are **provider response fields**, not three independent merchant request fields. Execute is payment/execute, Query is query/payment, search is general/search-transaction, refund is refund/payment/transaction and status is refund/payment/status. Confirm the exact request/response field names, auth format, checkout host and callback examples against the official current portal before actual provider tests. Every outbound fetch uses a 30s AbortController. The D1 token coordinator atomically records the shared two-call rolling-hour budget, including Refresh, before a provider call; encrypted token is reused, refresh attempted on demand within five minutes of expiry. During concurrency wait or exhausted budget the service fails closed rather than stampeding Grant. 
Order ID is random merchantInvoiceNumber; the active invoice unique index blocks repeated checkout. Executing/refunding never blindly repeats after timeouts. Query/Refund Status confirm server-side results. Unknown or mismatched results remain held for manual review. A cancel/failure callback alone is not proof that starting another payment is safe; the invoice stays blocked for review. Scheduled recovery uses the existing five-minute cron; no extra cron binding.

## ৪. Sandbox S-2 / S-3
1. Confirm the test environment and migration. Enable the Sandbox from V2 settings only; click Test connection. Grant is cached; do not press it repeatedly or force refresh for evidence.
2. Create a demo invoice for a small value. This creates an isolated DEMO customer code and invoice number, not an ERP customer record.
3. Create payment and open the verified checkout URL. Use only bKash supplied test wallets and provided test PIN/OTP in the provider sandbox UI. Do not use real wallets or include PIN/OTP in the report.
4. Complete or cancel the provider journey. A verified Completed payment updates only bkash_v2_sandbox_invoices. Check History, Query and Search.
5. For a completed Sandbox order, enter the unique merchant invoice number and refund approval ID, choose full/partial amount and refund. Reuse the same approval ID for status-check, not a second refund request. Unknown refund is held; no automatic resubmission.
6. Copy JSON under Sandbox Request / Response JSON. Evidence includes operation, UTC timestamp (epoch milliseconds), sanitized request and response, HTTP status and elapsed time. No tokens, keys, secret headers, wallet numbers or callback signature/URL are retained. Provide sanitized evidence to bKash in the existing email thread; confirm if they require a specific additional non-secret field. Never send raw secrets. The log page shows up to 100 most recent calls; capture evidence after each test. No automatic log deletion or existing DB purge.
7. Run the synthetic isolation and bridge tests below first. Actual bKash test responses must come from the separately approved Sandbox environment, never fabricated from the mocked fixtures.

## ৫. Local QA and remaining real release gates
```sh
node --experimental-transform-types scripts/test-bkash-v2-isolation.mjs
node --experimental-transform-types scripts/test-bkash-v2-live-bridge.mjs
node scripts/test-phase1-api-baseline.mjs
```
Node 24+ required for the SQLite synthetic fixtures. The second test uses the existing actual settlement engine and synthetic database tables; verifies legacy PayBill/Nagad, V2 proof gates, one payment/expiry renewal and replay denial. The freeze guard pins only two new approved candidate hashes; all historical owner-accepted records remain unchanged.
The review branch is not Production-ready until full repo build/typecheck, actual preview-browser testing, exact Oracle QA, official bKash Sandbox S-3 approval, Production S-4/S-5 credentials, S-6 readiness and S-7 UAT plus explicit owner release approval. Do not bypass any gate.
 
## ৬. Production limitations and safety
- A V2 verified live merchant account, scopes, central payment feature policy, active finance account and independent V2 switch are required. Existing PayBill account or its shared settlement mode cannot enable V2. Establish the new account through existing authorized merchant workflow and official production validation; the preview does not provision it.
- The current existing package-tariff trigger recognizes PayBill provider IDs only. **V2 live checkout for tariff/wallet/reseller-dependent invoices is blocked before Create and again in settlement.** Do not delete or alter the existing tariff trigger or wallet records. A separately approved V2 tariff integration is needed if relevant.
- Production refunds are locked: issuing money back without a verified, separately approved ERP ledger/expiry reversal would be unsafe. Sandbox full/partial refund and status are implemented. Production refund must be implemented with authorized accounting reconciliation before go-live if required.
- The checkout integration uses a standalone customer route so the existing Customer Portal is unchanged. Link it from a separately approved customer-facing entry point (or supply its direct URL) after Production readiness.
- No new automatic public customer-facing gateway selection, production deploy, migration, live credential, real payment, live refund, main merge or actual provider test is authorized by this review.

## ৭. TEST-001 dedicated staging and no-code controls — 2026-12-20
The owner explicitly approved using the existing empty `isp-erp-pr-preview-db` (no additional D1). The dedicated staging worker `jupiterbd-bkash-v2-test001` binds exclusively to that preview DB and its separate preview KV, not production. It uses the branch's actual settlement engine, not mocked payment records. Its standalone owner-access UI intentionally does not load the entire ERP or customer portal. Restricted to exact TEST-001, one preview-only merchant and a DB marker matched against a server-only deployment secret. If another customer or live merchant appears, all test settlement is denied. No router queue, external messaging or production cron is configured.
The approved preview migrations are the original V2 migration, the preview-marker migration `2026-12-20-bkash-v2-test001-preview.sql` (now under scripts/fixtures, not in the production migration list) and encrypted credential control migration `2026-12-20-bkash-v2-credential-controls.sql`. Never seed the marker or TEST-001 on production. Preview-only customer/package/branch/invoice rows use existing ERP tables. The initial invoice UAT-TEST-001-001 is ৳10. After successful payment, Payment Receipt is the actual ERP payment row, settlement and invoice joined, clearly marked Sandbox. Additional test invoice uses the same customer only.
No-code buttons: Master ON/OFF (OFF blocks new Create, not outstanding verification); mode selector (preview Live locked); separate Sandbox and Production credential boxes (write-only encrypted storage; typed show/hide, stored secret not returned); Test Connection (respects shared grant budget and cached token). In the full ERP V2 settings candidate, future approved live deployments can select Sandbox/Live if each profile's endpoints and credentials are configured; switching mode disables Master and is blocked while any payment/refund unresolved. Production secrets must never be entered in staging. Existing general PayBill/Nagad Settings, merchant role/verification and credential fields are retained. The current generic gateway controls are reused as-is; this candidate does not claim every provider's connection test performs live network verification.
To compile the restricted staging worker without Cloudflare build minutes: `node --experimental-transform-types scripts/build-bkash-v2-test001-stage.mjs <fresh-output-dir>`. This produces modules for manual isolated Worker upload, not an ERP release. No real provider credentials in source. Run `node --experimental-transform-types scripts/test-bkash-v2-preview-engine.mjs` for the actual settlement fixture's isolation assertion. Deployment is separate from main production or the full ERP Preview build.

### Existing ERP Payments menu entry — TEST-001
The approved feature branch shows a **TEST-001 Sandbox Test** section under the existing Settings → Payments → bKash Tokenized Checkout V2 page. No new sidebar menu, PayBill/Nagad changes, live customer or database write. At the separately authorized ERP release, set the deployment-owned non-secret variable `BKASH_V2_TEST001_URL` to `https://jupiterbd-bkash-v2-test001.josimbd.workers.dev/`. The link is HTTPS-only, requires a separate origin, accepts no credentials, query string or fragment and is available only to the already-authorized payment settings staff. It opens the isolated access-key-protected console; it does not transfer ERP session or credentials. If absent or invalid, the page shows a safe unavailable state. The link alone never enables production payments and is not a production activation authorization.

### Live Auto Settlement (owner-requested behavior)
For a correctly scoped, verified ordinary invoice, independent V2 Live Master ON and Auto Settlement ON require a provider server response with Completed, matching payment ID, merchant invoice, exact amount, currency, intent and unique trxID. The existing settlement engine posts the payment, ledger, Paid status and expiry atomically without staff approval; guarded network renewal is queued without bypassing existing network/customer restrictions. Sandbox cancellation retains `cancel_review`; ambiguous/failure Live callbacks use `query_pending` and automatic Query recovery, never blind Execute or approval-as-proof. Invalid proof and unsupported merchant/tariff scopes remain blocked; no false Paid or unsafe renewal. This does not authorize live merchant activation or Production deployment. Actual Sandbox observation on 2026-12-20: `/v2/tokenized-checkout/query/payment` returned HTTP 200 with Initiated for the merchant; the alternative `payment/status` returned HTTP 403. The four specified test wallets were locked or unfunded, so provider Completed, live readiness, successful Search/Refund and S-3 sign-off remain unverified. Real evidence is separate from the passing synthetic tests.

## Owner-approved main ERP Sandbox cohort (20 December 2026)
The native V2 Settings page replaces the external TEST-001 link with owner-controlled ERP Sandbox. The first explicit confirmation creates a fixed cohort of existing active/non-archived, coded customers and a separate bKash V2 Sandbox finance account; enabling again does not enroll newly-added customers. Master defaults OFF. ERP Sandbox scope also defaults OFF. Master OFF or cohort OFF blocks ERP-test checkout, verified settlement and refunds; mode switches clear the cohort toggle and are blocked until unresolved orders are reconciled. Sandbox success updates actual test invoices, existing receipt/payment and settlement records, and eligible package expiry; it does not queue network renewal. Unsupported tariff/wallet invoices are not automatically paid. Existing branch data and merchant records are not rewritten. Provider test refunds do not automatically reverse the ERP record. Live remains locked until separate bKash production onboarding and reviewed activation. The migration is additive with no cohort, invoices or finance rows seeded by deployment. Two independently generated encryption keys are necessary before credential entry. The latest local QA is not a live provider or canonical Oracle acceptance receipt.

Initial cohort is bounded by the read-only owner-authorized 15-customer snapshot (max ID 15, UTC cutoff 2026-12-20 13:28:30), configured as two non-secret runtime variables. The first explicit settings confirmation cannot sweep in newly created customers before rollout.

## Admin Panel থেকে bKash V2 নিয়ন্ত্রণ

Payments → bKash V2-তে Sandbox বা Live বেছে সেই পরিবেশের প্রোফাইল সেভ করুন। Test Connection দিয়ে সংযোগ যাচাই করুন। পরিবেশ বদলালে নতুন চেকআউট বন্ধ থাকে। যাচাইকৃত মার্চেন্ট নির্বাচন করে Master ON করলে তবেই Live-এ গ্রাহকের জন্য চালু হবে। পুরোনো UAT অনুমোদন এই অনুমতি দেয় না।

নির্দিষ্ট ইনভয়েসের সংখ্যা বা পরীক্ষার মেয়াদ নেই। লগইন করা গ্রাহকের নিজের বকেয়া ও ছাড় সমন্বয়ের পর ঠিক যে পরিমাণ বাকি আছে, কেবল সেটিই গ্রহণযোগ্য। একই ইনভয়েসে আরেকটি পেমেন্ট চলমান থাকলে দ্বিতীয়বার আদায় হবে না। Query, reconciliation ও receipt-এ একই লেনদেন মিলিয়ে দেখুন। Master OFF নতুন চেকআউট থামায়। আগে শুরু হওয়া লেনদেনের ফল যাচাই চলবে।

এই পরিবর্তনে কোনো লাইভ পরীক্ষা, রিলিজ বা সক্রিয়করণের অনুমতি দেওয়া হয় না। আগের রিলিজ যাচাইগুলো বহাল থাকবে।

### Form configuration without a separate Master switch step
The owner can enter and save credential/endpoint changes directly using the existing authenticated form. If an effective change requires pausing checkout, the form's explicitly labeled save action pauses the current Master first and keeps it OFF; it does not automatically activate payment. Unchanged, invalid, pending-order or rate-window-blocked changes do not require a manual toggle. Existing encrypted storage, unresolved order/refund restrictions, token lease/rate limits, matching merchant verification and UAT gate remain in effect. If a write fails after pausing, reload the current status and resolve the error before re-enabling. Global validity dates are configuration metadata; each saved branch merchant's actual UTC validity can be edited separately with its original verified/draft/disabled status unchanged. All saved live V2 merchant rows (including drafts, disabled or future/expired accounts) can be selected, but only a currently valid verified matching branch merchant can be activated for settlement. Global V2 credentials are selectable configuration, never an independent settlement account.
