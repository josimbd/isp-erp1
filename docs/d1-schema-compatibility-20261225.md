# Device history and SMS projection — review checkpoint

- The newer SMS selector already validates the canonical projection shape and its compound key. Do not overwrite it with the older, weaker selector.
- Existing customer detail reads already authorize the customer and scope history to the verified installation. Missing history stays unavailable; unverified observations are never invented.
- The optional additive device-history SQL is preserved from #1115 and exercised by the isolated compatibility test. It introduces no writer, backfill or device action.
- This review does not modify the standard publisher allowlist or approve production schema application. Exact authorization, isolated restoration, existing migration ledger and full release verification apply.
