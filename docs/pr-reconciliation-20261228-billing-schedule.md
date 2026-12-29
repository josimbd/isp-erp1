# Billing schedule stale-form protection — #878

Historical source PR #878 tip `36d2b413466f352f6585e09175c8e8f9f966f906` included a schedule revision guard and another dashboard quick-settings editor, along with older activation invoice coverage and router changes. Current permanent billing, existing two authorized settings surfaces and the accepted current router transports remain authoritative. The extra dashboard editor, competing activation writer, old invoice SQL and router configuration are not copied.

## Verified defect and corrected behavior

The actual `/api/monthly-billing-settings` action accepted an outdated submission (HTTP 200) and could overwrite the schedule and independent proration preference. The current Billing Run and Billing/Grace policy forms both submit the full schedule. Neither had a revision fence.

Both now read the same full schedule, proration and permanent-mode snapshot in one DB query. The existing forms send that snapshot's revision; an older/missing revision or a concurrent update returns 409 with a simple reload/review message. The atomic schedule UPDATE checks the current whole revision and current installation-wide scope. The proration write and audit require the successful preceding statement; a blocked schedule write cannot change either. No user/customer invoice, recharge history, payment, router control, schedule execution or schema changes are made. A permanent installation still refuses disabling auto billing. The preset UI distinguishes the permanent first-cycle rule from late-connection scheduler proration, rather than promising a full first month.

## Evidence, limitations and rollback

`node scripts/test-billing-proration.mjs` invokes the actual loader/action and existing manual/scheduled writers in SQLite. It reproduces the stale form and tests positive versioned save, unrelated schedule change and proration-only change at commit time, scope assignment during save, zero audit/side effects on rejection, permanent disable denial, unchanged discount/VAT/activation/replay/leap/short-month behaviors. Older incompatible schema retains preview fallback but cannot submit an unversioned schedule. Existing tests run under the canonical QA; no new workflow or protected financial engine change. Revert the review commit to roll back; no D1 migration is involved.
