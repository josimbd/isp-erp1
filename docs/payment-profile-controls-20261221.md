# Owner-reviewed payment profile controls (2026-12-21 Asia/Dhaka)

Base: `9489c4c215905840fbefa29112883b5dd34b7013`.
Owner approval following freeze warning: “হ্যাঁ, শুধু এই নির্দিষ্ট পরিবর্তন ও candidate hash অনুমোদন”.
Historical Phase 1 freeze manifest and guards have not been rewritten. This records the exact candidate for review, not a new lifetime freeze or proof of live acceptance.

## Candidate source SHA-256 (LF normalized)

- `app/routes/settings-payments.tsx`: `740eaaaa6ea632862123a4a05d55bc845a447fe48be15f341273556424e47921`
- `app/lib/bkash-v2-vault.server.ts`: `04b85acb4747d16227d64675e6959dd87ea035db5b27d0d2f78849c3b597dbd2`
- `app/lib/bkash-v2.server.ts`: `abf63728157d652ac3f6da4944a00fe165d500a7d676c3f30a89eb7f6988973c`
- `app/lib/bkash-v2-token.server.ts`: `309395e2ec030fcc40df615b5abd8ab9ba302247e6a4391e96128924b857f4fe`
- `app/routes/settings.payments.bkash-v2.tsx`: `7586364780ca6823a2fdcf45cfc78889bed41d219f46a5e7cfe6cca789780781`
- `app/lib/payment-merchant-vault.server.ts`: `dfcf9d4e34ed4243fd04350c59a56b8f061332237c127111c3aeac6345f44968`
- `app/lib/payment-global-profile.server.ts`: `e11fc35e9e3d573b5267aa5ed1b982735c216838de8ec0324b22abf0cd150e46`
- `app/components/PaymentsSuitePanels.tsx`: `22321b9ce59caf737427decc34cf198c76cb7500cf05985b5c8022e609360945`

## Runtime boundaries

- Global profiles use the existing encrypted merchant KV namespace and scoped envelope; existing branch merchant records, V2 credentials, provider settlement, D1 schema and proxy configurations are not migrated or overwritten automatically.
- A requested Sandbox/Live mode or enabled preference is not permission to accept funds. Where no authenticated provider adapter exists, profile controls remain usable while actual processing stays unavailable.
- bKash V2 stores inactive production credentials independently; real live mode, merchant validity, settlement and server-approved endpoint gates remain enforced. Existing pending-payment and Preview fences are retained. The token cache retains its rate budget; cached checks must not be reported as fresh remote responses.
- PayBill and webhook are inbound protocols; local credential readiness cannot establish remote authentication or prove settlement. Smart Routing and Expire Pool continue to use their existing gateway and access policies.
- The root website is a different Pages deployment. Scope only explicit public payment callback paths to the ERP Worker; do not redirect the entire website, `/payment/` or its assets. Provider origin checks are unchanged; a routed path is not verified end-to-end payment availability.

## Synthetic verification

- `node scripts/test-payment-global-profiles.mjs`
- `node scripts/test-bkash-v2-profile-preference.mjs`
- `node scripts/test-bkash-v2-isolation.mjs`
- `npm run build` (includes existing logo tests); TypeScript check required.

No real payment or provider connection is created by these tests.
